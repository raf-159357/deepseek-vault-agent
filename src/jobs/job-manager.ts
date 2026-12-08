/** Durable serial chunk runner. It runs while the plugin is loaded; the OS may suspend it. */
import type { App } from "obsidian";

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
}
export type JobProcessor = (chunk: string, index: number, job: Readonly<BackgroundJob>, signal: AbortSignal) => Promise<string>;
export type JobListener = (jobs: ReadonlyArray<Readonly<BackgroundJob>>) => void;

/** Jobs contain source text and output, never credentials. Keep this file local to the vault. */
export class BackgroundJobManager {
	private readonly path: string;
	private jobs: BackgroundJob[] = [];
	private readonly processors = new Map<string, JobProcessor>();
	private readonly listeners = new Set<JobListener>();
	private active: { id: string; controller: AbortController } | null = null;
	private pumping = false;
	private stopped = false;
	private persistence: Promise<void> = Promise.resolve();
	private storageFault: string | null = null;
	private initialized = false;

	constructor(private readonly app: App, pluginId: string) {
		this.path = `${app.vault.configDir}/plugins/${pluginId}/jobs.json`;
	}

	registerProcessor(kind: string, processor: JobProcessor): void {
		this.processors.set(kind, processor);
	}

	/** Load once on plugin start, after registering processors. Invalid data is an error, not an empty queue. */
	async load(): Promise<void> {
		if (this.initialized) throw new Error("Background job manager is already loaded");
		try {
			await this.readCheckpoint();
			this.initialized = true;
			this.storageFault = null;
			this.emit();
		} catch (error) {
			this.storageFault = error instanceof Error ? error.message : String(error);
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
				job.results.length > job.chunks.length || !job.status || !statuses.includes(job.status)) {
				throw new Error("Invalid background job checkpoint");
			}
			return { id: job.id, kind: job.kind, title: job.title, chunks: job.chunks, results: job.results,
				status: job.status === "running" ? "queued" : job.status, updatedAt: typeof job.updatedAt === "number" ? job.updatedAt : 0,
				error: typeof job.error === "string" ? job.error : undefined };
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
		this.requireLoaded();
		if (this.stopped) throw new Error("Job manager has stopped");
		if (!this.processors.has(kind)) throw new Error(`No processor registered for ${kind}`);
		if (!chunks.length || !chunks.every((x) => typeof x === "string")) throw new Error("Job needs at least one chunk");
		const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
		this.jobs.push({ id, kind, title, chunks: [...chunks], results: [], status: "queued", updatedAt: Date.now() });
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
		job.error = undefined;
		job.updatedAt = Date.now();
		await this.save();
		this.emit();
		this.resumePendingJobs();
	}

	/** Abort current work on plugin unload. Persisted running jobs are recovered as queued on load. */
	dispose(): void {
		this.stopped = true;
		this.active?.controller.abort();
		this.listeners.clear();
	}

	private requireJob(id: string): BackgroundJob {
		const job = this.jobs.find((item) => item.id === id);
		if (!job) throw new Error("Background job not found");
		return job;
	}

	private requireLoaded(): void {
		if (!this.initialized) throw new Error("Background job checkpoint was not loaded; existing file is preserved");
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
		const write = this.persistence.catch(() => undefined).then(async () => {
			try {
				await this.app.vault.adapter.write(this.path, snapshot);
				this.storageFault = null;
			} catch (error) {
				this.storageFault = error instanceof Error ? error.message : String(error);
				throw error;
			}
		});
		this.persistence = write;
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
						const result = await processor(job.chunks[index], index, { ...job, chunks: [...job.chunks], results: [...job.results] }, controller.signal);
						// Even if paused while the request was in flight, retain a returned paid result.
						job.results.push(result);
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
						job.error = error instanceof Error ? error.message : String(error);
						job.updatedAt = Date.now();
						try { await this.save(); } catch { /* Keep failure visible in memory. */ }
						this.emit();
					}
				} finally { this.active = null; }
			}
		} finally { this.pumping = false; }
	}
}
