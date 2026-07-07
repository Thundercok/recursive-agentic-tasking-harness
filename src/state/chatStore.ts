import { useCallback, useState } from 'react';
import type { HarnessJobState, ProposedAction, ViewSpec } from '../types/viewSpec';
import type { RouteDecision } from '../transport/router';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  route?: RouteDecision;
  viewSpec?: ViewSpec;
  harnessJob?: HarnessJobState;
  attachments?: string[];
}

function nowTime(): string {
  return new Date().toTimeString().slice(0, 8);
}

function makeMsgId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function useChatStore() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isBusy, setIsBusy] = useState(false);

  const appendUserMessage = useCallback((text: string, attachments?: string[]): string => {
    const id = makeMsgId('msg-u');
    setMessages((prev) => [
      ...prev,
      {
        id,
        role: 'user',
        text,
        timestamp: nowTime(),
        attachments,
      },
    ]);
    return id;
  }, []);

  const appendAssistantMessage = useCallback(
    (payload: {
      text: string;
      route?: RouteDecision;
      viewSpec?: ViewSpec;
      harnessJob?: HarnessJobState;
    }): string => {
      const id = makeMsgId('msg-a');
      setMessages((prev) => [
        ...prev,
        {
          id,
          role: 'assistant',
          text: payload.text,
          timestamp: nowTime(),
          route: payload.route,
          viewSpec: payload.viewSpec,
          harnessJob: payload.harnessJob,
        },
      ]);
      return id;
    },
    []
  );

  const updateAssistantMessage = useCallback(
    (
      messageId: string,
      updater: (msg: ChatMessage) => ChatMessage
    ) => {
      setMessages((prev) => prev.map((m) => (m.id === messageId ? updater(m) : m)));
    },
    []
  );

  const updateProposedActionStatus = useCallback(
    (
      actionId: string,
      status: NonNullable<ProposedAction['status']>,
      resultNote?: string
    ) => {
      setMessages((prev) =>
        prev.map((msg) => {
          let changed = false;
          let nextJob = msg.harnessJob;
          let nextSpec = msg.viewSpec;

          if (nextJob && nextJob.actions.some((a) => a.id === actionId)) {
            changed = true;
            nextJob = {
              ...nextJob,
              actions: nextJob.actions.map((a) =>
                a.id === actionId ? { ...a, status, resultNote } : a
              ),
            };
          }

          if (nextSpec && nextSpec.kind === 'action_card') {
            const jobData = nextSpec.data as HarnessJobState;
            if (jobData.actions.some((a) => a.id === actionId)) {
              changed = true;
              nextSpec = {
                ...nextSpec,
                data: {
                  ...jobData,
                  actions: jobData.actions.map((a) =>
                    a.id === actionId ? { ...a, status, resultNote } : a
                  ),
                },
              };
            }
          }

          if (nextSpec && nextSpec.kind === 'code_review') {
            const reviewData = nextSpec.data as { proposedActions?: ProposedAction[] };
            if (reviewData.proposedActions?.some((a) => a.id === actionId)) {
              changed = true;
              nextSpec = {
                ...nextSpec,
                data: {
                  ...reviewData,
                  proposedActions: reviewData.proposedActions.map((a) =>
                    a.id === actionId ? { ...a, status, resultNote } : a
                  ),
                },
              };
            }
          }

          return changed ? { ...msg, harnessJob: nextJob, viewSpec: nextSpec } : msg;
        })
      );
    },
    []
  );

  const clearMessages = useCallback(() => {
    setMessages([]);
  }, []);

  return {
    messages,
    isBusy,
    setIsBusy,
    appendUserMessage,
    appendAssistantMessage,
    updateAssistantMessage,
    updateProposedActionStatus,
    clearMessages,
  };
}
