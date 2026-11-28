export type MessageSender = 'customer' | 'remote';

export type MessageStatus = 'sending' | 'sent' | 'delivered' | 'seen' | 'queued';

export interface ChatAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mimeType: string;
  size: number;
  url: string;
}

export interface ChatAudio {
  url: string;
  mimeType: string;
  durationSec: number;
  storageId?: string;
  fileName?: string;
}

export interface ChatMessage {
  id: string;
  text: string;
  sender: MessageSender;
  timestamp: number;
  status: MessageStatus;
  attachments?: ChatAttachment[];
  audio?: ChatAudio;
}

export interface SendMessagePayload {
  text?: string;
  attachments?: ChatAttachment[];
  audio?: ChatAudio;
}

export interface WelcomeAudioData {
  storageId: string;
  fileName: string;
  mimeType: string;
  durationSec: number;
  url?: string;
}

export interface WelcomeMessageItem {
  id: string;
  type: 'text' | 'audio';
  text: string;
  audio?: WelcomeAudioData;
}

export interface WelcomeConfig {
  enabled: boolean;
  messages: WelcomeMessageItem[];
}

export interface ConversationSummary {
  sessionId: string;
  customerLabel: string;
  lastMessageText: string;
  lastSender: 'customer' | 'remote' | 'welcome';
  messageCount: number;
  unreadByAdmin: number;
  welcomeSent: boolean;
  secondReplySent: boolean;
  thirdReplySent: boolean;
  fourthReplySent: boolean;
  welcomeCallUsed: boolean;
  updatedAt: number;
}

export type UnsubscribeFn = () => void;

export type SequenceKey =
  | 'welcome'
  | 'secondReply'
  | 'thirdReply'
  | 'fourthReply'
  | 'afterCall'
  | 'repeatCall';

export interface WelcomeCallConfig {
  enabled: boolean;
  videoId: string;
  videoFileName: string;
  videoMimeType: string;
  videoDurationSec: number;
  callDurationSec: number;
  ringDurationSec: number;
  videoUrl?: string;
}

export interface BrandProfile {
  displayName: string;
  logoDataUrl: string;
  appIconDataUrl: string;
}

/**
 * Clean messaging service contract backed by Cloud Firestore.
 */
export interface MessagingService {
  getCustomerSessionId(): string;
  getMessages(): Promise<ChatMessage[]>;
  sendMessage(payload: string | SendMessagePayload): Promise<ChatMessage>;
  subscribe(listener: (messages: ChatMessage[]) => void): UnsubscribeFn;
  getSequenceConfig(key: SequenceKey): Promise<WelcomeConfig>;
  saveSequenceConfig(
    key: SequenceKey,
    config: WelcomeConfig,
  ): Promise<WelcomeConfig>;
  getWelcomeConfig(): Promise<WelcomeConfig>;
  saveWelcomeConfig(config: WelcomeConfig): Promise<WelcomeConfig>;
  getSecondReplyConfig(): Promise<WelcomeConfig>;
  saveSecondReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig>;
  getThirdReplyConfig(): Promise<WelcomeConfig>;
  saveThirdReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig>;
  getFourthReplyConfig(): Promise<WelcomeConfig>;
  saveFourthReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig>;
  getWelcomeCallConfig(): Promise<WelcomeCallConfig>;
  saveWelcomeCallConfig(
    config: WelcomeCallConfig,
  ): Promise<WelcomeCallConfig>;
  subscribeWelcomeCallConfig(
    listener: (config: WelcomeCallConfig) => void,
  ): UnsubscribeFn;
  hasUsedWelcomeCall(): Promise<boolean>;
  markWelcomeCallUsed(): Promise<void>;
  triggerCallFollowUp(kind: 'afterCall' | 'repeatCall'): Promise<void>;
  subscribeBrandProfile(
    listener: (profile: BrandProfile) => void,
  ): UnsubscribeFn;
  saveBrandProfile(profile: BrandProfile): Promise<BrandProfile>;
  subscribeConversations(
    listener: (conversations: ConversationSummary[]) => void,
  ): UnsubscribeFn;
  subscribeConversationMessages(
    sessionId: string,
    listener: (messages: ChatMessage[]) => void,
  ): UnsubscribeFn;
  sendAdminReply(sessionId: string, text: string): Promise<void>;
  markConversationRead(sessionId: string): Promise<void>;
  clearConversation(sessionId: string): Promise<void>;
}
