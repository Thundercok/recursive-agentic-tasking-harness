import type { Express } from 'express';
import { ALLOWED_RAT_CORE_AGENTS, ALLOWED_RAT_MODES, FREE_FALLBACK_MODEL, MODEL } from './env.ts';
import { formatApiError, getAiClient, getGeminiApiKey, isRateLimitError } from './gemini.ts';
import { optimizeChatTurnForCacheAndDiet } from '../src/engine/tokenDiet.ts';
import { isStubModeEnabled, streamStubChatResponse } from './stubMode.ts';
import type { AiRoutesDeps } from './aiRoutes.ts';
import { AGENT_RUN_TIMEOUT_MS, MAX_RUN_PROMPT_CHARS, NAME_THE_PROJECT, buildRatCoreRunScript, projectOf } from './ratCoreExecutors.ts';
import { normalizeChatBody } from './chatBody.ts';
import { secretRefusal } from './secretGuard.ts';

/** What tokenDiet attaches to a Gemini turn: six files, these image types, under 8,000,000 base64 characters. */
const MAX_CHAT_FILES = 6;
const CHAT_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_CHAT_IMAGE_B64 = 8_000_000;

/** Earlier turns the local agent sees, newest kept first when they do not all fit. */
const LOCAL_HISTORY_CHARS = 24_000;

/**
 * The local agent runs one prompt with no memory of this chat; Gemini gets the whole history. Put the
 * earlier turns in front of the new message so a follow-up still makes sense.
 */
export function buildLocalChatPrompt(messages: Array<{ role: 'user' | 'model'; content: string }>): string {
  const latest = messages.at(-1)?.content ?? '';
  const earlier: string[] = [];
  let used = 0;
  for (let i = messages.length - 2; i >= 0; i -= 1) {
    const line = `${messages[i].role === 'model' ? 'Assistant' : 'User'}: ${messages[i].content}`;
    if (used + line.length > LOCAL_HISTORY_CHARS) break;
    earlier.unshift(line);
    used += line.length;
  }
  if (earlier.length === 0) return latest;
  return `Earlier in this conversation:\n\n${earlier.join('\n\n')}\n\nThe new message, to answer now:\n\n${latest}`;
}

/** The line that says a local run was stopped, not failed: '' when it ran to its end. A cap stop is a pause. */
export function localStopNote(stopped?: string, detail?: string): string {
  const why = (detail || '').trim();
  if (stopped === 'loop_guard') return `■ Stopped by rat: ${why || 'the agent repeated the same tool call'}.`;
  if (stopped === 'cancelled') return '■ Stopped: the run was cancelled.';
  if (stopped === 'turn_cap') return `⏸ Paused at the safety cap${why ? ` (${why})` : ''}. Say continue to go on.`;
  return '';
}

export function registerChatStreamRoute(app: Express, deps: AiRoutesDeps): void {
  // Streaming Multimodal Conversational Chat (SSE via @google/genai + local rat fallback)
  app.post('/api/chat/stream', async (req, res) => {
    const body = normalizeChatBody(req.body);

    const combinedRawMessages: Array<{ role?: string; content?: string }> = Array.isArray(body.messages)
      ? body.messages
      : [
          ...(Array.isArray(body.history) ? body.history : []),
          ...(typeof body.message === 'string' && body.message.trim()
            ? [{ role: 'user', content: body.message }]
            : []),
        ];

    const kept = combinedRawMessages
      .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
      .slice(-16);
    // Older turns are context and stay capped; the newest one is what the user asks now, and cutting it
    // dropped the question at the end of a pasted log without a word.
    const cleanedMessages: Array<{ role: 'user' | 'model'; content: string }> = kept.map((m, i) => {
      const content = (m.content ?? '').trim();
      return {
        role: m.role === 'assistant' || m.role === 'model' ? ('model' as const) : ('user' as const),
        content: i === kept.length - 1 ? content : content.slice(0, 16000),
      };
    });
    const newestLength = cleanedMessages.at(-1)?.content.length ?? 0;
    if (newestLength > MAX_RUN_PROMPT_CHARS) {
      res.status(413).json({
        error: `Message is ${newestLength} characters; the limit is ${MAX_RUN_PROMPT_CHARS}. Attach the file instead of pasting it.`,
      });
      return;
    }

    const sendsFiles = [body.images, body.attachments, body.textExcerpts].some((a) => Array.isArray(a) && a.length > 0);
    const sendsImages = [body.images, body.attachments].some(
      (a) => Array.isArray(a) && a.some((f) => typeof f.data === 'string' && f.data.length > 0)
    );
    // Files past the sixth, an image of a type Gemini is not sent, or one over the size it is sent
    // were left out of the request without a word (tokenDiet's attachment rules).
    const sentFiles: Array<{ name?: string; mimeType?: string; data?: string; textExcerpt?: string }> = Array.isArray(body.attachments)
      ? body.attachments
      : [
          ...(Array.isArray(body.images) ? body.images : []),
          ...(Array.isArray(body.textExcerpts) ? body.textExcerpts.map((e) => ({ name: e.name, textExcerpt: e.excerpt })) : []),
        ];
    if (sentFiles.length > MAX_CHAT_FILES) {
      res.status(400).json({ error: `This message has ${sentFiles.length} files; a message takes up to ${MAX_CHAT_FILES}. Send the rest in another message.` });
      return;
    }
    for (const [i, f] of sentFiles.entries()) {
      if (typeof f.data !== 'string' || !f.data) continue;
      const label = f.name?.trim() || `image ${i + 1}`;
      if (!CHAT_IMAGE_MIMES.has(f.mimeType ?? '')) {
        res.status(415).json({
          error: `${label} is ${f.mimeType || 'of no stated type'}; chat takes ${[...CHAT_IMAGE_MIMES].join(', ')} images. Convert it first.`,
        });
        return;
      }
      if (f.data.length >= MAX_CHAT_IMAGE_B64) {
        res.status(413).json({
          error: `${label} is about ${Math.round((f.data.length * 3) / 4 / 1e5) / 10} MB; chat takes images under about 6 MB. Shrink it first.`,
        });
        return;
      }
    }

    if (cleanedMessages.length === 0 && !sendsFiles) {
      res.status(400).json({ error: 'At least one message is required.' });
      return;
    }

    // The newest message is what the user just typed. History ending with the model's reply sent that
    // reply to the local agent as the prompt.
    // An image sent with no text is the new turn. Files ride on the closing user turn, so give them one:
    // without it Gemini got the history and never the image.
    if (sendsFiles && cleanedMessages.at(-1)?.role !== 'user') {
      cleanedMessages.push({ role: 'user', content: 'See the attached file.' });
    }
    const newest = cleanedMessages[cleanedMessages.length - 1];
    if (newest.role !== 'user') {
      res.status(400).json({ error: "The last message must be the user's; this history ends with the assistant's reply." });
      return;
    }
    // A key in it goes nowhere.
    const secret = secretRefusal(newest.content);
    if (secret) {
      res.status(400).json({ code: 'SECRET_IN_PROMPT', error: secret });
      return;
    }

    // The local agent used to run every chat turn in build mode, the one that edits files.
    const chatMode = typeof body.mode === 'string' && body.mode.trim() ? body.mode.trim().toLowerCase() : 'build';
    if (!ALLOWED_RAT_MODES.has(chatMode)) {
      res.status(400).json({ error: `Unknown mode "${body.mode}". Use one of: ${[...ALLOWED_RAT_MODES].join(', ')}.` });
      return;
    }

    const effBypass = Boolean(body.bypassDiet);

    if (isStubModeEnabled()) {
      let disconnected = false;
      res.on('close', () => {
        if (!res.writableEnded) {
          disconnected = true;
        }
      });
      const latestUserMsg = cleanedMessages[cleanedMessages.length - 1]?.content || '';
      const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'build';
      const projectName =
        body.projectContext?.projectName?.trim() || body.projectName?.trim() || 'Local Workspace';
      const normalizedAttachments = Array.isArray(body.attachments)
        ? body.attachments.slice(0, 6)
        : [
            ...(Array.isArray(body.images) ? body.images : []),
            ...(Array.isArray(body.textExcerpts)
              ? body.textExcerpts.map((e) => ({ name: e.name, textExcerpt: e.excerpt }))
              : []),
          ].slice(0, 6);
      const attachmentNames = normalizedAttachments
        .map((a) => (typeof a.name === 'string' ? a.name.trim() : ''))
        .filter(Boolean);
      const rawDocNames = body.projectContext?.docNames ?? body.docNames;
      const docSummary =
        Array.isArray(rawDocNames) && rawDocNames.length > 0
          ? rawDocNames.slice(0, 8).join(', ')
          : 'none';
      const dietRes = optimizeChatTurnForCacheAndDiet({
        messages: cleanedMessages,
        attachments: normalizedAttachments,
        projectName,
        mode: rawMode,
        docSummary,
        bypassDiet: effBypass,
      });

      await streamStubChatResponse({
        res,
        prompt: latestUserMsg,
        mode: rawMode,
        projectName,
        attachmentNames,
        bypassDiet: effBypass,
        dietSummary: {
          savedTokens: dietRes.totalSavedTokens,
          dedupSavedTokens: dietRes.dedupSavedTokens,
          sliceSavedTokens: dietRes.sliceSavedTokens,
          logSavedTokens: dietRes.logSavedTokens,
          events: dietRes.events,
        },
        isDisconnected: () => disconnected,
      });
      return;
    }

    const activeLaneHint =
      typeof body.projectContext?.activeLane === 'string' &&
      body.projectContext.activeLane !== 'auto' &&
      ALLOWED_RAT_CORE_AGENTS.has(body.projectContext.activeLane.trim().toLowerCase())
        ? body.projectContext.activeLane.trim().toLowerCase()
        : null;

    const hasGeminiKey = Boolean(deps.getAiClient || getGeminiApiKey());

    if (!hasGeminiKey) {
      // The local agents read text only: answering without the image (or about the last reply) misleads.
      if (sendsImages) {
        res.status(422).json({
          code: 'IMAGE_NEEDS_GEMINI',
          error:
            'Images need Gemini: the local agent cannot see them. Add GEMINI_API_KEY to the server\'s .env and restart, or send the question without the image.',
        });
        return;
      }
      const latestUserMsg = cleanedMessages[cleanedMessages.length - 1]?.content || '';
      // The local agent works in the project the caller names (never the server's own folder, the RAT checkout), and
      // read-only: build mode with no worktree edited that folder in place. Plan, architect and ask stay as asked.
      const project = projectOf(req.body);
      if (deps.hasRatCore && latestUserMsg && !project) {
        res.status(400).json({
          code: 'PROJECT_REQUIRED',
          error: `Without GEMINI_API_KEY, chat runs a local agent, which needs a project. ${NAME_THE_PROJECT}`,
        });
        return;
      }
      if (deps.hasRatCore && latestUserMsg) {
        const coreChatScript = buildRatCoreRunScript(false);
        // Stop the rat run if the client goes away before we answer, as /api/rat-core/run does.
        const controller = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });

        const coreFallback = await deps.runRatCorePython(
          coreChatScript,
          {
            prompt: buildLocalChatPrompt(cleanedMessages),
            agent: activeLaneHint,
            mode: chatMode === 'build' ? 'ask' : chatMode,
            project,
            format: 'chat',
            useWorktree: false,
            expandAttachments: false,
          },
          AGENT_RUN_TIMEOUT_MS,
          controller.signal
        );
        if (controller.signal.aborted) return;
        const coreData = coreFallback.ok
          ? (coreFallback.data as {
              ok?: boolean;
              agent?: string;
              version?: string;
              response?: string;
              tokens?: number;
              error?: string;
              stopped?: string;
              stoppedDetail?: string;
            })
          : null;
        const stopNote = localStopNote(coreData?.stopped, coreData?.stoppedDetail);
        const answer = typeof coreData?.response === 'string' ? coreData.response.trim() : '';

        if (coreData?.ok && (answer || stopNote)) {
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();

          const modelLabel = `${coreData.agent || 'rat'} (${coreData.version || 'prepaid'})`;
          // A run rat stopped (loop guard) or that was cancelled is a stopped reply, not an error.
          const text = stopNote ? (answer ? `${answer}\n\n${stopNote}` : stopNote) : answer;
          const billed =
            typeof coreData.tokens === 'number' && coreData.tokens > 0
              ? coreData.tokens
              : Math.max(1, Math.round((latestUserMsg.length + text.length) / 4));
          res.write(
            `data: ${JSON.stringify({ type: 'delta', text, delta: text, model: modelLabel })}\n\n`
          );
          res.write(
            `data: ${JSON.stringify({ type: 'done', done: true, model: modelLabel, tokens: billed, ...(coreData.stopped ? { stopped: coreData.stopped } : {}) })}\n\n`
          );
          res.end();
          return;
        }

        // rat ran and failed (out of quota, timed out, CLI error): say that, not "nothing configured".
        if (!controller.signal.aborted && !res.headersSent) {
          const why = coreFallback.ok
            ? typeof coreData?.error === 'string' && coreData.error.trim()
              ? coreData.error.trim()
              : 'the local agent returned no answer'
            : coreFallback.reason;
          res.status(502).json({ code: 'LOCAL_RUN_FAILED', error: `Local agent run failed: ${why}` });
          return;
        }
      }

      res.status(503).json({
        code: 'NO_GEMINI_KEY',
        error:
          'No GEMINI_API_KEY or local CLI runtime (ollama, claude, gemini) is configured on the server yet. Add GEMINI_API_KEY in server secrets to enable streaming chat.',
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    // 'close' on the request fires as soon as its body has been read, so it says nothing about the client.
    // The response closing before we end it does.
    let clientDisconnected = false;
    res.on('close', () => {
      if (!res.writableEnded) clientDisconnected = true;
    });

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!clientDisconnected && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    let activeModel = MODEL;
    let outputChars = 0;
    let reportedTokens = 0;
    let usageRecorded = false;
    const recordUsage = () => {
      if (usageRecorded) return;
      usageRecorded = true;
      const inputChars = cleanedMessages.reduce((acc, m) => acc + m.content.length, 0);
      const billed = reportedTokens > 0 ? reportedTokens : Math.max(1, Math.round((inputChars + outputChars) / 4));
      return billed;
    };

    try {
      const ai = (deps.getAiClient ?? getAiClient)();
      const normalizedAttachments: Array<{
        name?: string;
        mimeType?: string;
        data?: string;
        textExcerpt?: string;
      }> = Array.isArray(body.attachments)
        ? body.attachments.slice(0, 6)
        : [
            ...(Array.isArray(body.images) ? body.images : []),
            ...(Array.isArray(body.textExcerpts)
              ? body.textExcerpts.map((e) => ({ name: e.name, textExcerpt: e.excerpt }))
              : []),
          ].slice(0, 6);

      const rawDocNames = body.projectContext?.docNames ?? body.docNames;
      const docSummary =
        Array.isArray(rawDocNames) && rawDocNames.length > 0
          ? rawDocNames.slice(0, 8).join(', ')
          : 'none';
      const projectName =
        body.projectContext?.projectName?.trim() || body.projectName?.trim() || 'Local Workspace';
      const rawMode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'build';

      const dietRes = optimizeChatTurnForCacheAndDiet({
        messages: cleanedMessages,
        attachments: normalizedAttachments,
        projectName,
        mode: rawMode,
        docSummary,
        bypassDiet: effBypass,
      });

      let cachedTokens = 0;

      // A stalled upstream used to leave the chat spinning forever: give up after streamIdleMs of silence.
      const idleMs = deps.streamIdleMs ?? 90_000;
      const upstream = new AbortController();
      res.on('close', () => upstream.abort());
      const withinIdle = <T,>(p: Promise<T>): Promise<T> =>
        new Promise<T>((resolve, reject) => {
          const timer = setTimeout(() => {
            upstream.abort();
            reject(new Error(`Gemini stopped sending for ${Math.round(idleMs / 100) / 10} s; the answer was cut off. Try again.`));
          }, idleMs);
          p.then(
            (v) => {
              clearTimeout(timer);
              resolve(v);
            },
            (e) => {
              clearTimeout(timer);
              reject(e);
            }
          );
        });

      const streamFromModel = async (targetModel: string) => {
        const stream = await withinIdle(
          ai.models.generateContentStream({
            model: targetModel,
            contents: dietRes.contents,
            config: { systemInstruction: dietRes.systemInstruction, abortSignal: upstream.signal },
          })
        );
        const it = stream[Symbol.asyncIterator]();
        for (;;) {
          const step = await withinIdle(it.next());
          if (step.done) break;
          const chunk = step.value;
          if (clientDisconnected || res.writableEnded) {
            void it.return?.(undefined);
            break;
          }
          const chunkUsage = (
            chunk as {
              usageMetadata?: {
                totalTokenCount?: number;
                cachedContentTokenCount?: number;
              };
            }
          ).usageMetadata;
          if (typeof chunkUsage?.totalTokenCount === 'number' && chunkUsage.totalTokenCount > 0) {
            reportedTokens = chunkUsage.totalTokenCount;
          }
          if (
            typeof chunkUsage?.cachedContentTokenCount === 'number' &&
            chunkUsage.cachedContentTokenCount > 0
          ) {
            cachedTokens = Math.max(cachedTokens, chunkUsage.cachedContentTokenCount);
          }
          const delta = chunk.text;
          if (delta) {
            outputChars += delta.length;
            writeEvent({ type: 'delta', text: delta, delta, model: targetModel });
          }
        }
      };

      try {
        await streamFromModel(MODEL);
      } catch (primaryErr) {
        if (isRateLimitError(primaryErr) && outputChars === 0 && !clientDisconnected) {
          activeModel = FREE_FALLBACK_MODEL;
          await streamFromModel(FREE_FALLBACK_MODEL);
        } else {
          throw primaryErr;
        }
      }

      // A stopped answer still spent the prompt and what streamed before the stop.
      if (clientDisconnected) {
        if (reportedTokens > 0 || outputChars > 0) recordUsage();
        return;
      }

      if (!res.writableEnded) {
        const billedTokens = recordUsage() ?? 0;

        writeEvent({
          type: 'diet',
          bypassed: effBypass,
          savedTokens: dietRes.totalSavedTokens + cachedTokens,
          dedupSavedTokens: dietRes.dedupSavedTokens,
          sliceSavedTokens: dietRes.sliceSavedTokens,
          logSavedTokens: dietRes.logSavedTokens,
          cacheReadTokens: cachedTokens,
          events: dietRes.events,
        });

        writeEvent({ type: 'done', done: true, model: activeModel, tokens: billedTokens });
        res.end();
      }
    } catch (err) {
      // An answer that broke off half way still spent the prompt and what streamed before the break.
      if (reportedTokens > 0 || outputChars > 0) recordUsage();
      const formatted = formatApiError(err);
      writeEvent({ type: 'error', message: formatted.message, status: formatted.status });
      if (!res.writableEnded) {
        res.end();
      }
    }
  });
}
