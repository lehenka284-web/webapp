import React, {useEffect, useRef, useState} from 'react';
import {
  Check,
  CheckCheck,
  Circle,
  Clock,
  FileText,
  Pause,
  Play,
  X,
} from 'lucide-react';
import {AnimatePresence, motion} from 'motion/react';
import type {ChatAudio, ChatMessage, MessageStatus} from '../types/chat';

interface MessageBubbleProps {
  message: ChatMessage;
}

const WAVEFORM_BARS = [
  0.35, 0.65, 0.45, 0.9, 0.55, 0.75, 0.4, 0.95, 0.6, 0.8,
  0.5, 0.7, 0.85, 0.45, 0.65, 0.9, 0.5, 0.75, 0.4, 0.6,
  0.85, 0.55, 0.7, 0.45,
];

function formatMessageTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const StatusIcon: React.FC<{status: MessageStatus}> = ({status}) => {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={status}
        initial={{opacity: 0, scale: 0.75}}
        animate={{opacity: 1, scale: 1}}
        exit={{opacity: 0, scale: 0.75}}
        transition={{duration: 0.14, ease: [0.16, 1, 0.3, 1]}}
        className="inline-flex items-center justify-center"
        aria-label={status}
      >
        {status === 'queued' && <Clock className="w-3 h-3 stroke-[2]" />}
        {(status === 'sending' || status === 'sent') && (
          <Check className="w-3.5 h-3.5 stroke-[2.2]" />
        )}
        {status === 'delivered' && (
          <CheckCheck className="w-3.5 h-3.5 stroke-[2.2]" />
        )}
        {status === 'seen' && <Circle className="w-2.5 h-2.5 stroke-[2.5]" />}
      </motion.span>
    </AnimatePresence>
  );
};

const VoiceNotePlayer: React.FC<{audio: ChatAudio; isCustomer: boolean}> = ({
  audio,
  isCustomer,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [resolvedDuration, setResolvedDuration] = useState(audio.durationSec);

  useEffect(() => {
    setResolvedDuration(audio.durationSec);
  }, [audio.durationSec]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    const onLoadedMetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setResolvedDuration(el.duration);
      }
    };
    const onTimeUpdate = () => {
      setCurrentTime(el.currentTime || 0);
      const total =
        Number.isFinite(el.duration) && el.duration > 0
          ? el.duration
          : resolvedDuration;
      setProgress(total > 0 ? Math.min(100, (el.currentTime / total) * 100) : 0);
    };
    const onEnded = () => {
      setIsPlaying(false);
      setProgress(0);
      setCurrentTime(0);
    };
    const onPause = () => setIsPlaying(false);

    el.addEventListener('loadedmetadata', onLoadedMetadata);
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('ended', onEnded);
    el.addEventListener('pause', onPause);
    return () => {
      el.removeEventListener('loadedmetadata', onLoadedMetadata);
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('pause', onPause);
    };
  }, [resolvedDuration]);

  const togglePlay = async () => {
    const el = audioRef.current;
    if (!el || !audio.url) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      try {
        await el.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    }
  };

  const handleSeek = (index: number) => {
    const el = audioRef.current;
    if (!el) return;
    const total =
      Number.isFinite(el.duration) && el.duration > 0
        ? el.duration
        : resolvedDuration;
    if (total > 0) {
      const ratio = index / WAVEFORM_BARS.length;
      el.currentTime = ratio * total;
      setProgress(ratio * 100);
      setCurrentTime(el.currentTime);
    }
  };

  return (
    <div className="flex items-center gap-3 min-w-[215px] sm:min-w-[245px] py-0.5">
      <audio ref={audioRef} src={audio.url} preload="metadata" />
      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause voice message' : 'Play voice message'}
        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 ${
          isCustomer
            ? 'bg-white/20 text-white hover:bg-white/30'
            : 'bg-[#0099FF] text-white hover:bg-[#19A5FF]'
        }`}
      >
        {isPlaying ? (
          <Pause className="w-4 h-4 fill-current" />
        ) : (
          <Play className="w-4 h-4 fill-current ml-0.5" />
        )}
      </button>

      <div className="flex-1 min-w-0">
        <div
          className="h-7 flex items-center gap-[3px]"
          role="slider"
          aria-label="Audio playback progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          tabIndex={0}
        >
          {WAVEFORM_BARS.map((heightRatio, index) => {
            const barPercent = ((index + 1) / WAVEFORM_BARS.length) * 100;
            const isActive = progress >= barPercent - 2;
            return (
              <button
                key={index}
                type="button"
                onClick={() => handleSeek(index)}
                tabIndex={-1}
                aria-hidden="true"
                className={`w-[3px] rounded-full transition-colors cursor-pointer ${
                  isActive
                    ? isCustomer
                      ? 'bg-white'
                      : 'bg-[#0099FF]'
                    : 'bg-white/25 hover:bg-white/40'
                }`}
                style={{height: `${Math.round(heightRatio * 24)}px`}}
              />
            );
          })}
        </div>
        <div className="mt-0.5 text-[11px] tabular-nums opacity-85">
          {isPlaying || currentTime > 0
            ? formatDuration(currentTime)
            : formatDuration(resolvedDuration)}
        </div>
      </div>
    </div>
  );
};

export const MessageBubble: React.FC<MessageBubbleProps> = ({message}) => {
  const isCustomer = message.sender === 'customer';
  const timeLabel = formatMessageTime(message.timestamp);
  const [previewImage, setPreviewImage] = useState<string | null>(null);

  const images =
    message.attachments?.filter((item) => item.kind === 'image') ?? [];
  const files =
    message.attachments?.filter((item) => item.kind === 'file') ?? [];

  return (
    <>
      <motion.div
        initial={{opacity: 0, y: 8, scale: 0.98}}
        animate={{opacity: 1, y: 0, scale: 1}}
        transition={{duration: 0.18, ease: [0.16, 1, 0.3, 1]}}
        className={`flex w-full ${isCustomer ? 'justify-end' : 'justify-start'}`}
      >
        <div
          className={`max-w-[82%] sm:max-w-[72%] px-3.5 py-2.5 shadow-sm ${
            isCustomer
              ? 'bg-[#047857] text-[#F8FAFC] rounded-2xl rounded-br-sm border border-emerald-500/20'
              : 'bg-[#171B24] text-[#F3F5F8] rounded-2xl rounded-bl-sm border border-white/[0.08]'
          }`}
        >
          {images.length > 0 && (
            <div
              className={`grid gap-1.5 ${
                images.length > 1 ? 'grid-cols-2' : 'grid-cols-1'
              } ${message.text || files.length > 0 ? 'mb-2' : ''}`}
            >
              {images.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => setPreviewImage(img.url)}
                  className="overflow-hidden rounded-xl bg-black/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                >
                  <img
                    src={img.url}
                    alt={img.name}
                    referrerPolicy="no-referrer"
                    className="w-full max-h-64 object-cover block"
                  />
                </button>
              ))}
            </div>
          )}

          {files.length > 0 && (
            <div className={`space-y-1.5 ${message.text ? 'mb-2' : ''}`}>
              {files.map((file) => (
                <a
                  key={file.id}
                  href={file.url}
                  download={file.name}
                  className="flex items-center gap-2.5 rounded-xl bg-black/20 hover:bg-black/30 px-3 py-2 transition-colors"
                >
                  <FileText className="w-4 h-4 shrink-0 opacity-90" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium truncate">
                      {file.name}
                    </p>
                    <p className="text-[11px] opacity-75 tabular-nums">
                      {formatFileSize(file.size)}
                    </p>
                  </div>
                </a>
              ))}
            </div>
          )}

          {message.audio && (
            <VoiceNotePlayer audio={message.audio} isCustomer={isCustomer} />
          )}

          {message.text && (
            <p className="text-[15px] leading-[1.45] whitespace-pre-wrap break-words tracking-[0.005em]">
              {message.text}
            </p>
          )}

          <div
            className={`mt-1 flex items-center gap-1.5 text-[11px] tabular-nums ${
              isCustomer
                ? 'justify-end text-emerald-100/80'
                : 'justify-start text-[#9CA3AF]'
            }`}
          >
            <span>{timeLabel}</span>
            {isCustomer && <StatusIcon status={message.status} />}
          </div>
        </div>
      </motion.div>

      {previewImage && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
        >
          <button
            type="button"
            onClick={() => setPreviewImage(null)}
            aria-label="Close preview"
            className="absolute top-4 right-4 min-h-[44px] min-w-[44px] rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={previewImage}
            alt="Full size attachment"
            referrerPolicy="no-referrer"
            className="max-w-full max-h-[85dvh] rounded-2xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  );
};
