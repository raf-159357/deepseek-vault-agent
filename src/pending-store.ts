/**
 * 待确认的写操作存盘。
 * 手机上 Obsidian 很容易被系统回收，辛苦准备了十条改写，一切后台就没了。
 * 这里把队列写在插件目录里，下次打开弹窗时接着用。
 */
import type { App } from "obsidian";
import type { PendingOp } from "./types";
import { asRecord, asString } from "./json";

const FILE = "pending-queue.json";
/** 超过这个时间的队列不再恢复，避免拿起一份上个月的旧草稿 */
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_OPS = 40;
const pendingWrites = new WeakMap<App, Map<string, Promise<void>>>();
const activeBatches = new WeakMap<App, Set<string>>();
const uncertainBatches = new WeakMap<App, Set<string>>();

function flags(map: WeakMap<App, Set<string>>, app: App): Set<string> {
	let set = map.get(app);
	if (!set) { set = new Set(); map.set(app, set); }
	return set;
}

export function pendingBatchActive(app: App, pluginId: string): boolean {
	return flags(activeBatches, app).has(pluginId);
}

export function claimPendingBatch(app: App, pluginId: string): void {
	if (pendingBatchActive(app, pluginId)) throw new Error("另一窗口正在执行待确认操作，请等待其完成。");
	if (flags(uncertainBatches, app).has(pluginId)) throw new Error("上次操作状态不明，请先检查目标并处理队列。");
	flags(activeBatches, app).add(pluginId);
}

export function releasePendingBatch(app: App, pluginId: string): void {
	flags(activeBatches, app).delete(pluginId);
}

function queuePath(app: App, pluginId: string): string {
	return `${app.vault.configDir}/plugins/${pluginId}/${FILE}`;
}

function serializeWrite(app: App, pluginId: string, operation: () => Promise<void>): Promise<void> {
	let writes = pendingWrites.get(app);
	if (!writes) { writes = new Map(); pendingWrites.set(app, writes); }
	const previous = writes.get(pluginId) ?? Promise.resolve();
	const next = previous.catch(() => undefined).then(operation);
	writes.set(pluginId, next);
	return next;
}

/** 执行过程中记录剩余队列；失败必须阻止后续写入。 */
export async function savePendingCheckpoint(app: App, pluginId: string, ops: PendingOp[]): Promise<void> {
	if (pendingBatchActive(app, pluginId) || flags(uncertainBatches, app).has(pluginId)) throw new Error("队列正在执行或有状态不明的操作，不能覆盖存档。");
	if (ops.length > MAX_OPS) throw new Error("待执行操作超过存档上限。");
	const snapshot = JSON.stringify({ at: Date.now(), ops });
	await serializeWrite(app, pluginId, async () => {
		const current = await readState(app, pluginId);
		if (current.inFlight) throw new Error("存在状态不明的操作，不能覆盖存档。");
		await app.vault.adapter.write(queuePath(app, pluginId), snapshot);
	});
}

export async function savePending(app: App, pluginId: string, ops: PendingOp[]): Promise<void> {
	try {
		if (!ops.length) {
			await clearPending(app, pluginId);
			return;
		}
		await savePendingCheckpoint(app, pluginId, ops);
	} catch {
		/* 存不下就算了，不能因为存档失败挡住主流程 */
	}
}

export async function clearPending(app: App, pluginId: string): Promise<void> {
	try {
		if (pendingBatchActive(app, pluginId) || flags(uncertainBatches, app).has(pluginId)) return;
		await serializeWrite(app, pluginId, async () => {
			const state = await readState(app, pluginId);
			if (state.inFlight) return;
			const path = queuePath(app, pluginId);
			if (await app.vault.adapter.exists(path)) await app.vault.adapter.remove(path);
		});
	} catch {
		/* 同上 */
	}
}

/** After explicit user review, discard the entire queue; never called automatically. */
export async function discardPendingStrict(app: App, pluginId: string, allowUncertain = false): Promise<void> {
	if (pendingBatchActive(app, pluginId)) throw new Error("另一窗口仍在执行，不能丢弃队列。");
	await serializeWrite(app, pluginId, async () => {
		if (!allowUncertain) {
			const state = await readState(app, pluginId);
			if (state.inFlight || flags(uncertainBatches, app).has(pluginId)) throw new Error("队列有状态不明的操作，请先检查目标。");
		}
		const path = queuePath(app, pluginId);
		if (await app.vault.adapter.exists(path)) await app.vault.adapter.remove(path);
	});
	flags(uncertainBatches, app).delete(pluginId);
}

function parseOp(raw: unknown): PendingOp | null {
	const rec = asRecord(raw);
	if (!rec) return null;
	const kind = asString(rec.kind);
	const path = asString(rec.path);

	if (kind === "write") {
		const mode = asString(rec.mode);
		const content = asString(rec.content);
		if (!path || !content) return null;
		if (mode !== "create" && mode !== "append" && mode !== "overwrite") return null;
		const images = Array.isArray(rec.images) ? rec.images.filter((value): value is string => typeof value === "string" && /^shot-\d+$/.test(value)) : undefined;
		return { kind: "write", path, mode, content, images };
	}
	if (kind === "folder") {
		return path ? { kind: "folder", path } : null;
	}
	if (kind === "move") {
		const from = asString(rec.from);
		const to = asString(rec.to);
		return from && to ? { kind: "move", from, to } : null;
	}
	if (kind === "delete") {
		return path ? { kind: "delete", path } : null;
	}
	return null;
}

export interface PendingCheckpoint { ops: PendingOp[]; inFlight: boolean; }

async function readState(app: App, pluginId: string): Promise<PendingCheckpoint> {
	const path = queuePath(app, pluginId);
	if (!(await app.vault.adapter.exists(path))) return { ops: [], inFlight: false };
	const rec = asRecord(JSON.parse(await app.vault.adapter.read(path)));
	if (!rec || !Array.isArray(rec.ops) || typeof rec.at !== "number" || !Number.isFinite(rec.at) ||
		(rec.inFlight !== undefined && typeof rec.inFlight !== "boolean")) throw new Error("待执行队列存档损坏或格式不明。");
	const ops = rec.ops.map(parseOp);
	if (ops.some((op) => !op) || ops.length > MAX_OPS || (rec.inFlight === true && !ops.length)) throw new Error("待执行队列存档内容不完整。");
	if (rec.inFlight !== true && Date.now() - rec.at > MAX_AGE_MS) return { ops: [], inFlight: false };
	return { ops: ops as PendingOp[], inFlight: rec.inFlight === true };
}

export async function loadPendingState(app: App, pluginId: string): Promise<PendingCheckpoint> {
	let state: PendingCheckpoint = { ops: [], inFlight: false };
	await serializeWrite(app, pluginId, async () => { state = await readState(app, pluginId); });
	if (flags(uncertainBatches, app).has(pluginId)) state.inFlight = true;
	return state;
}

/** Compatibility helper never returns an operation whose completion is unknown. */
export async function loadPending(app: App, pluginId: string): Promise<PendingOp[]> {
	try {
		const state = await loadPendingState(app, pluginId);
		return state.inFlight ? [] : state.ops;
	} catch { return []; }
}

function comparable(ops: PendingOp[]): string {
	return JSON.stringify(ops.map((op) => parseOp(op)));
}

/** Persist the exact remaining queue and mark its first operation before touching the vault. */
export async function markPendingInFlight(app: App, pluginId: string, ops: PendingOp[]): Promise<void> {
	if (!pendingBatchActive(app, pluginId) || !ops.length || ops.length > MAX_OPS) throw new Error("无法开始待执行操作。");
	let attemptedWrite = false;
	try {
		await serializeWrite(app, pluginId, async () => {
			const previous = await readState(app, pluginId);
			if (previous.inFlight || (previous.ops.length && comparable(previous.ops) !== comparable(ops))) {
				throw new Error("队列存档与当前操作不一致，请先检查并处理。");
			}
			attemptedWrite = true;
			await app.vault.adapter.write(queuePath(app, pluginId), JSON.stringify({ at: Date.now(), ops, inFlight: true }));
		});
		flags(uncertainBatches, app).add(pluginId);
	} catch (error) {
		if (attemptedWrite) flags(uncertainBatches, app).add(pluginId);
		throw error;
	}
}

/** Clear the marker only after the vault operation succeeds and the remaining queue is durable. */
export async function completePendingOperation(app: App, pluginId: string, remaining: PendingOp[]): Promise<void> {
	if (!pendingBatchActive(app, pluginId)) throw new Error("待执行批次未锁定。");
	try {
		await serializeWrite(app, pluginId, async () => {
			const state = await readState(app, pluginId);
			if (!state.inFlight || comparable(state.ops.slice(1)) !== comparable(remaining)) throw new Error("待执行队列标记不匹配。");
			await app.vault.adapter.write(queuePath(app, pluginId), JSON.stringify({ at: Date.now(), ops: remaining }));
		});
		flags(uncertainBatches, app).delete(pluginId);
	} catch (error) {
		flags(uncertainBatches, app).add(pluginId);
		throw error;
	}
}

/** Only after explicit user review: remove the uncertain operation and keep the rest. */
export async function resolvePendingUncertain(app: App, pluginId: string): Promise<PendingOp[]> {
	if (pendingBatchActive(app, pluginId)) throw new Error("另一窗口仍在执行，不能处理队列。");
	let remaining: PendingOp[] = [];
	await serializeWrite(app, pluginId, async () => {
		const state = await readState(app, pluginId);
		if (!state.inFlight) throw new Error("存档中没有可确认的操作，请检查后丢弃整个队列。");
		remaining = state.ops.slice(1);
		await app.vault.adapter.write(queuePath(app, pluginId), JSON.stringify({ at: Date.now(), ops: remaining }));
	});
	flags(uncertainBatches, app).delete(pluginId);
	return remaining;
}
