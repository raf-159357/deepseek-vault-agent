import { chatCompletionDetailed } from "../deepseek";
import type { DeepSeekVoiceSettings } from "../settings";
import { buildNotebookRequest, checkCitations, checkMindmap, type NotebookSource, type StudioAction } from "./core";

export * from "./core";

/**
 * The existing client reports API usage. Stable input prefixes can improve cache
 * reuse, but actual hits, model availability and pricing are provider controlled.
 */
export async function runNotebook(
	settings: DeepSeekVoiceSettings,
	sources: NotebookSource[],
	action: StudioAction,
	question = ""
) {
	const request = buildNotebookRequest(sources, action, question);
	const response = await chatCompletionDetailed(settings, request.messages);
	return {
		...response,
		references: request.references,
		citations: checkCitations(response.text, request.references),
		mindmap: action === "mind-map" ? checkMindmap(response.text) : null,
		partial: request.partial,
	};
}
