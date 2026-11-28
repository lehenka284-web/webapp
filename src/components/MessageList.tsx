import React, {useEffect, useRef} from 'react';
import {MessageSquare} from 'lucide-react';
import type {ChatMessage} from '../types/chat';
import {MessageBubble} from './MessageBubble';

interface MessageListProps {
  messages: ChatMessage[];
  isLoading: boolean;
}

export const MessageList: React.FC<MessageListProps> = ({
  messages,
  isLoading,
}) => {
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef<number>(0);

  useEffect(() => {
    if (!bottomAnchorRef.current) return;

    const behavior: ScrollBehavior =
      prevCountRef.current === 0 ? 'auto' : 'smooth';
    bottomAnchorRef.current.scrollIntoView({behavior, block: 'end'});
    prevCountRef.current = messages.length;
  }, [messages.length]);

  if (isLoading) {
    return (
      <div className="flex-1 overflow-y-auto chat-scroll px-4 sm:px-6 py-6 flex items-center justify-center">
        <div className="w-5 h-5 rounded-full border-2 border-white/15 border-t-emerald-400 animate-spin" />
      </div>
    );
  }

  if (messages.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto chat-scroll px-4 sm:px-6 py-8 flex flex-col items-center justify-center text-center">
        <div className="w-12 h-12 rounded-2xl bg-[#151922] border border-white/[0.08] flex items-center justify-center text-[#9CA3AF] mb-4">
          <MessageSquare className="w-5 h-5 stroke-[1.75]" />
        </div>
        <h2 className="text-base font-medium text-[#F3F5F8] mb-1.5">
          Start a conversation
        </h2>
        <p className="text-sm text-[#9CA3AF] max-w-[260px] leading-relaxed">
          Type a message below and press Enter or tap Send.
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex-1 overflow-y-auto chat-scroll px-4 sm:px-6 py-4 sm:py-6 space-y-3 overscroll-contain"
      role="log"
      aria-live="polite"
      aria-label="Message history"
    >
      {messages.map((msg) => (
        <MessageBubble key={msg.id} message={msg} />
      ))}
      <div ref={bottomAnchorRef} className="h-px w-full" aria-hidden="true" />
    </div>
  );
};
