import {useCallback, useEffect, useState} from 'react';
import {getMessagingService} from '../services/messagingService';
import type {ChatMessage, SendMessagePayload} from '../types/chat';

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSending, setIsSending] = useState<boolean>(false);

  useEffect(() => {
    const service = getMessagingService();
    let active = true;

    const unsubscribe = service.subscribe((updated) => {
      if (active) {
        setMessages(updated);
        setIsLoading(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const sendMessage = useCallback(
    async (payload: string | SendMessagePayload): Promise<boolean> => {
      const normalized: SendMessagePayload =
        typeof payload === 'string' ? {text: payload} : payload;

      const hasText = Boolean(normalized.text?.trim());
      const hasAttachments = Boolean(normalized.attachments?.length);
      const hasAudio = Boolean(normalized.audio);

      if (!hasText && !hasAttachments && !hasAudio) return false;

      setIsSending(true);
      try {
        const service = getMessagingService();
        await service.sendMessage(normalized);
        return true;
      } finally {
        setIsSending(false);
      }
    },
    [],
  );

  return {
    messages,
    isLoading,
    isSending,
    sendMessage,
  };
}
