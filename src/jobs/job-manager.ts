/** Durable serial chunk runner. It runs while the plugin is loaded; the OS may suspend it. */
import type { App } from "obsidian";
import { makePptxSynthesisPayload } from "./pptx-synthesis";

export type JobStatus = "queued" | "running" | "paused" | "failed" | "completed" | "cancelled";
export interface BackgroundJob {
	id: string;
	kind: string;
	title: string;
	chunks: string[];
	results: string[];
	status: JobStatus;
	updatedAt: number;
	error?: string;
	parentId?: string;
	/** True between persisting the intent and persisting its result. */
	inFlight?: boolean;
}
export type JobProcessor = (chunk: string, index: number, job: Readonly<BackgroundJob>, signal: AbortSignal) => Promise<string>;
export type JobListener = (jobs: ReadonlyArray<Readonly<BackgroundJob>>) => void;

interface CheckpointLane { owner: BackgroundJobManager | null; tail: Promise<void>; }
// Plugin reload can evaluate this module again. Keep the coordination registry
// on the shared host realm, while weak App keys avoid retaining closed vaults.
// No checkpoint contents or credentials are written by this registry.
const CHECKPOINT_LANES_KEY = Symbol.for("deepseek-vault-agent.jobs.checkpoint-lanes.v1");
const hostRegistry = globalThis as unknown as Record<symbol, unknown>;
const existingLanes = hostRegistry[CHECKPOINT_LANES_KEY];
if (existingLanes !== undefined && !(existingLanes instanceof WeakMap)) throw new Error("Background checkpoint coordinator is invalid");
const checkpointLanes = (existingLanes ?? (hostRegistry[CHECKPOINT_LANES_KEY] = new WeakMap())) as WeakMap<App, Map<string, CheckpointLane>>;
function checkpointLane(app: App, path: string): CheckpointLane {
	let paths = checkpointLanes.get(app);
	if (!paths) { paths = new Map(); checkpointLanes.set(app, paths); }
	let lane = paths.get(path);
	if (!lane) { lane = { owner: null, tail: Promise.resolve() }; paths.set(path, lane); }
	return lane;
}

/** Jobs contain source text and output, never credentials. Keep this file local to the vault. */
export class BackgroundJobManager {
	private readonly path: string;
	private readonly lane: CheckpointLane;
	private jobs: BackgroundJob[] = [];
	private readonly processors = new Map<string, JobProcessor>();
	private readonly listeners = new Set<JobListener>();
	private active: { id: string; controller: AbortController } | null = null;
	private pumping = false;
	private stopped = false;
	private storageFault: string | null = null;
	private initialized = false;

	constructor(private readonly app: App, pluginId: string) {
		this.path = `${app.vault.configDir}/plugins/${pluginId}/jobs.json`;
		this.lane = checkpointLane(app, this.path);
	}

	registerProcessor(kind: string, processor: JobProcessor): void {
		this.processors.set(kind, processor);
	}

	/** Load once on plugin start, after registering processors. Invalid data is an error, not an empty queue. */
	async load(): Promise<void> {
		if (this.initialized) throw new Error("Background job manager is already loaded");
		if (this.stopped) throw new Error("Background job manager has stopped");
		if (this.lane.owner && this.lane.owner !== this) throw new Error("Another background job manager owns this checkpoint");
		this.lane.owner = this;
		try {
			// A write already dispatched by the previous owner cannot be cancelled.
			// Wait for it before reading, so it cannot overwrite our later progress.
			await this.lane.tail.catch(() => undefined);
			if (this.stopped || this.lane.owner !== this) throw new Error("Background job manager has stopped");
			await this.readCheckpoint();
			if (this.stopped || this.lane.owner !== this) throw new Error("Background job manager has stopped");
			this.initialized = true;
			this.storageFault = null;
			this.emit();
		} catch (error) {
			this.storageFault = error instanceof Error ? error.message : String(error);
			if (this.lane.owner === this) this.lane.owner = null;
			throw error;
		}
	}

	private async readCheckpoint(): Promise<void> {
		if (!(await this.app.vault.adapter.exists(this.path))) return;
		const value: unknown = JSON.parse(await this.app.vault.adapter.read(this.path));
		if (!value || typeof value !== "object" || !Array.isArray((value as { jobs?: unknown }).jobs)) {
			throw new Error("Invalid background job checkpoint");
		}
		const jobs = (value as { jobs: unknown[] }).jobs;
		this.jobs = jobs.map((item): BackgroundJob => {
			if (!item || typeof item !== "object") throw new Error("Invalid background job");
			const job = item as Partial<BackgroundJob>;
			const statuses: JobStatus[] = ["queued", "running", "paused", "failed", "completed", "cancelled"];
			if (typeof job.id !== "string" || typeof job.kind !== "string" || typeof job.title !== "string" ||
				!Array.isArray(job.chunks) || !job.chunks.every((x) => typeof x === "string") ||
				!Array.isArray(job.results) || !job.results.every((x) => typeof x === "string") ||
				job.results.length > job.chunks.length || !job.status || !statuses.includes(job.status) ||
				(job.parentId !== undefined && typeof job.parentId !== "string") ||
				(job.inFlight !== undefined && typeof job.inFlight !== "boolean")) {
				throw new Error("Invalid background job checkpoint");
			}
			const uncertain = job.inFlight === true || job.status === "running";
			return { id: job.id, kind: job.kind, title: job.title, chunks: job.chunks, results: job.results,
				status: uncertain && job.status !== "cancelled" ? "failed" : job.status,
				updatedAt: typeof job.updatedAt === "number" ? job.updatedAt : 0,
				error: uncertain ? "请求可能已计费或仍在处理中，状态不明；请确认后手动继续。" : typeof job.error === "string" ? job.error : undefined,
				parentId: job.parentId, inFlight: uncertain };
		});
	}

	list(): BackgroundJob[] {
		return this.jobs.map((job) => ({ ...job, chunks: [...job.chunks], results: [...job.results] }));
	}

	get storageError(): string | null { return this.storageFault; }

	/** Explicitly retry writing all current state before restarting after a disk error. */
	async retryPersistence(): Promise<void> {
		this.requireLoaded();
		await this.save();
		this.emit();
		this.resumePendingJobs();
	}

	subscribe(listener: JobListener): () => void {
		this.listeners.add(listener);
		listener(this.list());
		return () => this.listeners.delete(listener);
	}

	async enqueue(kind: string, title: string, chunks: string[]): Promise<string> {
		return this.enqueueInternal(kind, title, chunks);
	}

	/** Explicit user action starts a paid synthesis only after every parent result is saved. */
	async enqueuePptxSynthesis(parentId: string): Promise<string> {
		this.requireLoaded();
		if (this.storageFault) throw new Error("任务存档出错，请先恢复存储并重试保存");
		const parent = this.requireJob(parentId);
		const payload = makePptxSynthesisPayload(parent);
		if (!this.processors.has("pptx-synthesis")) throw new Error("PPT 综合处理器尚未注册");
		// Flush the completed parent before allowing its derived paid request to enter the queue.
		await this.save();
		if (this.jobs.some((job) => job.kind === "pptx-synthesis" && job.parentId === parentId && job.status !== "cancelled")) {
			throw new Error("该 PPT 已有综合任务，请查看已有任务或继续失败任务");
		}
		return this.enqueueInternal("pptx-synthesis", `${parent.title} · 综合`, [payload], parentId);
	}

	private async enqueueInternal(kind: string, title: string, chunks: string[], parentId?: string): Promise<string> {
		this.requireLoaded();
		if (this.stopped) throw new Error("Job manager has stopped");
		if (!this.processors.has(kind)) throw new Error(`No processor registered for ${kind}`);
		if (!chunks.length || !chunks.every((x) => typeof x === "string")) throw new Error("Job needs at least one chunk");
		const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
		this.jobs.push({ id, kind, title, chunks: [...chunks], results: [], status: "queued", updatedAt: Date.now(), parentId });
		try { await this.save(); } catch (error) { this.jobs = this.jobs.filter((job) => job.id !== id); throw error; }
		this.emit();
		this.resumePendingJobs();
		return id;
	}

	/** Call after load or when the application becomes visible. No duplicate runner is started. */
	resumePendingJobs(): void {
		if (this.initialized && !this.stopped && !this.pumping && !this.storageFault) void this.pump();
	}

	async pause(id: string): Promise<void> { await this.changeStatus(id, "paused"); }
	async cancel(id: string): Promise<void> { await this.changeStatus(id, "cancelled"); }
	async resume(id: string): Promise<void> {
		this.requireLoaded();
		const job = this.requireJob(id);
		if (job.status !== "paused" && job.status !== "failed") return;
		job.status = "queued";
		// A live paused request can still return. Do not clear its marker until it does.
		if (this.active?.id !== id) job.inFlight = false;
		job.error = undefined;
		job.updatedAt = Date.now();
		await this.save();
		this.emit();
		this.resumePendingJobs();
	}

	/** Abort signals cannot cancel requestUrl; the persisted marker requires review on reload. */
	dispose(): void {
		this.stopped = true;
		this.active?.controller.abort();
		if (this.lane.owner === this) this.lane.owner = null;
		this.listeners.clear();
	}

	private requireJob(id: string): BackgroundJob {
		const job = this.jobs.find((item) => item.id === id);
		if (!job) throw new Error("Background job not found");
		return job;
	}

	private requireLoaded(): void {
		if (!this.initialized) throw new Error("Background job checkpoint was not loaded; existing file is preserved");
		if (this.stopped || this.lane.owner !== this) throw new Error("Background job manager has stopped");
	}

	private async changeStatus(id: string, status: "paused" | "cancelled"): Promise<void> {
		this.requireLoaded();
		const job = this.requireJob(id);
		if (job.status === "completed" || job.status === "cancelled") return;
		job.status = status;
		job.updatedAt = Date.now();
		if (this.active?.id === id) this.active.controller.abort();
		await this.save();
		this.emit();
	}

	private emit(): void {
		const snapshot = this.list();
		for (const listener of this.listeners) {
			try { listener(snapshot); } catch { /* A UI subscriber must not interrupt jobs. */ }
		}
	}

	private save(): Promise<void> {
		this.requireLoaded();
		const snapshot = JSON.stringify({ version: 1, jobs: this.jobs });
		// Queue writes to prevent a slower earlier checkpoint overwriting a newer one.
		const write = this.lane.tail.catch(() => undefined).then(async () => {
			this.requireLoaded();
			try {
				const dir = this.path.slice(0, this.path.lastIndexOf("/"));
				if (dir && typeof this.app.vault.adapter.mkdir === "function" && !(await this.app.vault.adapter.exists(dir))) {
					await this.app.vault.adapter.mkdir(dir);
				}
				await this.app.vault.adapter.write(this.path, snapshot);
				this.storageFault = null;
			} catch (error) {
				this.storageFault = error instanceof Error ? error.message : String(error);
				throw error;
			}
		});
		this.lane.tail = write;
		return write;
	}

	private async pump(): Promise<void> {
		if (this.pumping || this.stopped) return;
		this.pumping = true;
		try {
			while (!this.stopped && !this.storageFault) {
				const job = this.jobs.find((item) => item.status === "queued" && this.processors.has(item.kind));
				if (!job) break;
				const processor = this.processors.get(job.kind);
				if (!processor) break;
				const controller = new AbortController();
				this.active = { id: job.id, controller };
				job.status = "running";
				job.updatedAt = Date.now();
				try {
					await this.save();
					this.emit();
					while (!this.stopped && job.status === "running" && job.results.length < job.chunks.length) {
						const index = job.results.length;
						job.inFlight = true;
						await this.save();
						if (this.stopped || job.status !== "running") break;
						const result = await processor(job.chunks[index], index, { ...job, chunks: [...job.chunks], results: [...job.results] }, controller.signal);
						// requestUrl may finish after unload. Never let a retired owner mutate or write.
						if (this.stopped || this.lane.owner !== this) break;
						// Even if paused while the request was in flight, retain a returned paid result.
						job.results.push(result);
						job.inFlight = false;
						job.updatedAt = Date.now();
						await this.save();
						this.emit();
					}
					if (job.status === "running" && !this.stopped && job.results.length === job.chunks.length) {
						job.status = "completed";
						job.updatedAt = Date.now();
						await this.save();
						this.emit();
					}
				} catch (error) {
					if (!this.stopped && (job.status === "running" || this.storageFault)) {
						if (this.requireJob(job.id).status !== "cancelled") job.status = "failed";
						const detail = error instanceof Error ? error.message : String(error);
						job.error = job.inFlight ? `${detail}；请求可能已发送或计费，请核对后再决定是否继续。` : detail;
						job.updatedAt = Date.now();
						try { await this.save(); } catch { /* Keep failure visible in memory. */ }
						this.emit();
					}
				} finally { this.active = null; }
			}
		} finally { this.pumping = false; }
	}
}
