import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type DocumentData,
  type QuerySnapshot,
} from 'firebase/firestore';
import {
  OperationType,
  db,
  handleFirestoreError,
} from '../config/firebase';
import type {
  BrandProfile,
  ChatAttachment,
  ChatMessage,
  ConversationSummary,
  MessageStatus,
  MessagingService,
  SendMessagePayload,
  SequenceKey,
  UnsubscribeFn,
  WelcomeCallConfig,
  WelcomeConfig,
  WelcomeMessageItem,
} from '../types/chat';
import {
  compressAppIconPngForFirestore,
  compressImageForFirestore,
  compressLogoForFirestore,
  resolveFirestoreAudioUrl,
  resolveFirestoreVideoUrl,
  uploadAudioToFirestore,
  uploadVideoToFirestore,
} from './firebaseMedia';
import {getAudioBlob, getMediaBlob} from './mediaStorage';
import {
  enqueueOutboxMessage,
  getOrCreateBrowserSessionId,
  loadCachedMessages,
  loadOutboxQueue,
  outboxItemsToChatMessages,
  recoverIndexedDbSessionId,
  removeOutboxMessage,
  saveCachedMessages,
  type QueuedOutgoingMessage,
} from './browserChatStore';

const BRAND_CACHE_KEY = 'chat_brand_profile_v1';
const WELCOME_CALL_CACHE_KEY = 'chat_welcome_call_config_v1';
const WELCOME_CALL_USED_PREFIX = 'chat_welcome_call_used_v1_';

function createSafeId(prefix = ''): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  return prefix ? `${prefix}_${cleaned}` : cleaned;
}

function isNetworkUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as {code?: unknown}).code;
  const msg = error instanceof Error ? error.message.toLowerCase() : '';
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch')
  );
}

function toTimestampMs(val: unknown): number {
  if (val instanceof Timestamp) {
    return val.toMillis();
  }
  if (
    typeof val === 'object' &&
    val !== null &&
    typeof (val as {toMillis?: unknown}).toMillis === 'function'
  ) {
    return (val as {toMillis: () => number}).toMillis();
  }
  return Date.now();
}

async function mapSnapshotToMessages(
  snap: QuerySnapshot<DocumentData>,
): Promise<ChatMessage[]> {
  const rawList = snap.docs.map((docSnap) => {
    const data = docSnap.data();
    return {id: docSnap.id, data};
  });

  return Promise.all(
    rawList.map(async ({id, data}) => {
      const sender =
        data.sender === 'customer' ? 'customer' : ('remote' as const);
      const status: MessageStatus =
        data.status === 'delivered' || data.status === 'seen'
          ? data.status
          : 'sent';

      let audio: ChatMessage['audio'] | undefined;
      if (typeof data.audioId === 'string' && data.audioId) {
        const mimeType =
          typeof data.audioMimeType === 'string'
            ? data.audioMimeType
            : 'audio/mpeg';
        const durationSec =
          typeof data.audioDurationSec === 'number'
            ? data.audioDurationSec
            : 1;
        let url = '';
        try {
          url = (await resolveFirestoreAudioUrl(data.audioId, mimeType)) ?? '';
        } catch {
          url = '';
        }
        audio = {
          url,
          mimeType,
          durationSec,
          storageId: data.audioId,
        };
      }

      let attachments: ChatAttachment[] | undefined;
      if (typeof data.imageDataUrl === 'string' && data.imageDataUrl) {
        attachments = [
          {
            id: `${id}_att`,
            kind: 'image',
            name:
              typeof data.attachmentName === 'string'
                ? data.attachmentName
                : 'image.jpg',
            mimeType: 'image/jpeg',
            size:
              typeof data.attachmentSize === 'number'
                ? data.attachmentSize
                : 0,
            url: data.imageDataUrl,
          },
        ];
      } else if (
        typeof data.attachmentName === 'string' &&
        data.attachmentName
      ) {
        attachments = [
          {
            id: `${id}_att`,
            kind: 'file',
            name: data.attachmentName,
            mimeType: 'application/octet-stream',
            size:
              typeof data.attachmentSize === 'number'
                ? data.attachmentSize
                : 0,
            url: '',
          },
        ];
      }

      return {
        id,
        text: typeof data.text === 'string' ? data.text : '',
        sender,
        timestamp: toTimestampMs(data.createdAt),
        status,
        audio,
        attachments,
      };
    }),
  );
}

class FirebaseMessagingService implements MessagingService {
  private sessionId = getOrCreateBrowserSessionId();
  private sequenceTimers: number[] = [];
  private syncedMessages: ChatMessage[] = [];
  private customerListeners = new Set<(messages: ChatMessage[]) => void>();
  private isFlushingOutbox = false;

  getCustomerSessionId(): string {
    return this.sessionId;
  }

  private async emitCustomerMessages(): Promise<void> {
    if (this.customerListeners.size === 0) return;
    const queue = await loadOutboxQueue(this.sessionId);
    const queuedMsgs = await outboxItemsToChatMessages(queue);
    const combined = [...this.syncedMessages, ...queuedMsgs].sort(
      (a, b) => a.timestamp - b.timestamp,
    );
    this.customerListeners.forEach((cb) => cb(combined));
  }

  async getMessages(): Promise<ChatMessage[]> {
    const path = `conversations/${this.sessionId}/messages`;
    try {
      const q = query(collection(db, path), orderBy('createdAt', 'asc'));
      const snap = await getDocs(q);
      const mapped = await mapSnapshotToMessages(snap);
      await saveCachedMessages(this.sessionId, mapped);
      const queue = await loadOutboxQueue(this.sessionId);
      const queuedMsgs = await outboxItemsToChatMessages(queue);
      return [...mapped, ...queuedMsgs];
    } catch (error) {
      if (isNetworkUnavailableError(error)) {
        const cached = await loadCachedMessages(this.sessionId);
        const queue = await loadOutboxQueue(this.sessionId);
        const queuedMsgs = await outboxItemsToChatMessages(queue);
        return [...cached, ...queuedMsgs];
      }
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  subscribe(listener: (messages: ChatMessage[]) => void): UnsubscribeFn {
    this.customerListeners.add(listener);
    let active = true;
    let unsubSnapshot: UnsubscribeFn = () => {};

    const handleOnline = () => {
      void this.flushOutbox();
    };
    window.addEventListener('online', handleOnline);

    void (async () => {
      // Check IndexedDB recovery if localStorage/cookie was cleared since last visit
      const cachedInitial = await loadCachedMessages(this.sessionId);
      if (cachedInitial.length === 0) {
        const recovered = await recoverIndexedDbSessionId();
        if (recovered && recovered !== this.sessionId) {
          this.sessionId = recovered;
        }
      }

      if (!active) return;

      // Immediately hydrate browser-cached history + queued messages (even if offline)
      const hydrated = await loadCachedMessages(this.sessionId);
      if (!active) return;
      if (hydrated.length > 0 || this.syncedMessages.length === 0) {
        this.syncedMessages = hydrated;
      }
      await this.emitCustomerMessages();

      const path = `conversations/${this.sessionId}/messages`;
      const q = query(collection(db, path), orderBy('createdAt', 'asc'));

      unsubSnapshot = onSnapshot(
        q,
        (snap) => {
          void mapSnapshotToMessages(snap).then(async (mapped) => {
            if (!active) return;
            if (mapped.length > 0 || !snap.metadata.fromCache) {
              this.syncedMessages = mapped;
              await saveCachedMessages(this.sessionId, mapped);
            }
            await this.emitCustomerMessages();
          });
        },
        (error) => {
          const code = (error as {code?: unknown})?.code;
          if (code === 'permission-denied') {
            handleFirestoreError(error, OperationType.GET, path);
          }
        },
      );

      if (navigator.onLine) {
        void this.flushOutbox();
      }
    })();

    return () => {
      active = false;
      this.customerListeners.delete(listener);
      window.removeEventListener('online', handleOnline);
      unsubSnapshot();
    };
  }

  subscribeConversationMessages(
    sessionId: string,
    listener: (messages: ChatMessage[]) => void,
  ): UnsubscribeFn {
    const path = `conversations/${sessionId}/messages`;
    const q = query(collection(db, path), orderBy('createdAt', 'asc'));

    return onSnapshot(
      q,
      (snap) => {
        void mapSnapshotToMessages(snap).then((mapped) => {
          listener(mapped);
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, path);
      },
    );
  }

  subscribeConversations(
    listener: (conversations: ConversationSummary[]) => void,
  ): UnsubscribeFn {
    const path = 'conversations';
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'));

    return onSnapshot(
      q,
      (snap) => {
        const items: ConversationSummary[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            sessionId: docSnap.id,
            customerLabel:
              typeof d.customerLabel === 'string'
                ? d.customerLabel
                : `Customer ${docSnap.id.slice(-4)}`,
            lastMessageText:
              typeof d.lastMessageText === 'string' ? d.lastMessageText : '',
            lastSender:
              d.lastSender === 'remote' || d.lastSender === 'welcome'
                ? d.lastSender
                : 'customer',
            messageCount:
              typeof d.messageCount === 'number' ? d.messageCount : 0,
            unreadByAdmin:
              typeof d.unreadByAdmin === 'number' ? d.unreadByAdmin : 0,
            welcomeSent: Boolean(d.welcomeSent),
            secondReplySent: Boolean(d.secondReplySent),
            thirdReplySent: Boolean(d.thirdReplySent),
            fourthReplySent: Boolean(d.fourthReplySent),
            welcomeCallUsed: Boolean(d.welcomeCallUsed),
            updatedAt: toTimestampMs(d.updatedAt),
          };
        });
        listener(items);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, path);
      },
    );
  }

  private async queueMessageOffline(
    normalized: SendMessagePayload,
  ): Promise<ChatMessage> {
    const localId = createSafeId('queued');
    const createdAt = Date.now();
    let preparedAttachments = normalized.attachments;
    if (preparedAttachments?.length && preparedAttachments[0].kind === 'image') {
      const first = preparedAttachments[0];
      const compressed = await compressImageForFirestore(first.url);
      preparedAttachments = [{...first, url: compressed}];
    }

    const item: QueuedOutgoingMessage = {
      localId,
      createdAt,
      payload: {
        ...normalized,
        attachments: preparedAttachments,
      },
    };
    await enqueueOutboxMessage(this.sessionId, item);
    await this.emitCustomerMessages();

    return {
      id: localId,
      text: (normalized.text ?? '').trim().slice(0, 4000),
      sender: 'customer',
      timestamp: createdAt,
      status: 'queued',
      attachments: preparedAttachments,
      audio: normalized.audio,
    };
  }

  private async flushOutbox(): Promise<void> {
    if (this.isFlushingOutbox) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    this.isFlushingOutbox = true;
    try {
      const queue = await loadOutboxQueue(this.sessionId);
      for (const item of queue) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) break;
        try {
          await this.commitPayloadToFirestore(item.payload);
          await removeOutboxMessage(this.sessionId, item.localId);
          await this.emitCustomerMessages();
        } catch (err) {
          if (isNetworkUnavailableError(err)) {
            break;
          }
          await removeOutboxMessage(this.sessionId, item.localId);
        }
      }
    } finally {
      this.isFlushingOutbox = false;
    }
  }

  async sendMessage(payload: string | SendMessagePayload): Promise<ChatMessage> {
    const normalized: SendMessagePayload =
      typeof payload === 'string' ? {text: payload} : payload;

    const trimmed = (normalized.text ?? '').trim().slice(0, 4000);
    const attachments = normalized.attachments?.length
      ? normalized.attachments
      : undefined;
    const audio = normalized.audio;

    if (!trimmed && !attachments && !audio) {
      throw new Error('Cannot send an empty message.');
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return this.queueMessageOffline({text: trimmed, attachments, audio});
    }

    try {
      return await this.commitPayloadToFirestore({
        text: trimmed,
        attachments,
        audio,
      });
    } catch (error) {
      if (isNetworkUnavailableError(error)) {
        return this.queueMessageOffline({text: trimmed, attachments, audio});
      }
      throw error;
    }
  }

  private async commitPayloadToFirestore(
    normalized: SendMessagePayload,
  ): Promise<ChatMessage> {
    const trimmed = (normalized.text ?? '').trim().slice(0, 4000);
    const attachments = normalized.attachments?.length
      ? normalized.attachments
      : undefined;
    const audio = normalized.audio;

    let uploadedAudioId: string | undefined;
    if (audio) {
      const storageId = audio.storageId || createSafeId('voice');
      const blob = await getAudioBlob(storageId);
      if (blob) {
        await uploadAudioToFirestore(storageId, blob, audio.mimeType);
      }
      uploadedAudioId = storageId;
    }

    let compressedImage: string | undefined;
    let firstAtt: ChatAttachment | undefined;
    if (attachments && attachments.length > 0) {
      firstAtt = attachments[0];
      if (firstAtt.kind === 'image' && firstAtt.url) {
        compressedImage = await compressImageForFirestore(firstAtt.url);
      }
    }

    const convPath = `conversations/${this.sessionId}`;
    const messagesPath = `${convPath}/messages`;
    const convRef = doc(db, 'conversations', this.sessionId);
    const msgId = createSafeId('msg');
    const msgRef = doc(db, messagesPath, msgId);

    const previewText =
      trimmed ||
      (audio
        ? `Voice recording (${Math.max(1, Math.round(audio.durationSec))}s)`
        : firstAtt?.name || 'Attachment');

    let triggerKey: SequenceKey | null = null;

    try {
      const convSnap = await getDoc(convRef);
      const batch = writeBatch(db);

      if (!convSnap.exists()) {
        triggerKey = 'welcome';
        batch.set(convRef, {
          sessionId: this.sessionId,
          customerLabel: `Customer ${this.sessionId.slice(-4).toUpperCase()}`,
          lastMessageText: previewText.slice(0, 500),
          lastSender: 'customer',
          messageCount: 1,
          unreadByAdmin: 1,
          welcomeSent: true,
          secondReplySent: false,
          thirdReplySent: false,
          fourthReplySent: false,
          welcomeCallUsed: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const existingData = convSnap.data();
        const wasWelcomeSent = Boolean(existingData.welcomeSent);
        const wasSecondSent = Boolean(existingData.secondReplySent);
        const wasThirdSent = Boolean(existingData.thirdReplySent);
        const wasFourthSent = Boolean(existingData.fourthReplySent);

        if (!wasWelcomeSent) {
          triggerKey = 'welcome';
        } else if (!wasSecondSent) {
          triggerKey = 'secondReply';
        } else if (!wasThirdSent) {
          triggerKey = 'thirdReply';
        } else if (!wasFourthSent) {
          triggerKey = 'fourthReply';
        }

        batch.update(convRef, {
          lastMessageText: previewText.slice(0, 500),
          lastSender: 'customer',
          messageCount:
            (typeof existingData.messageCount === 'number'
              ? existingData.messageCount
              : 0) + 1,
          unreadByAdmin:
            (typeof existingData.unreadByAdmin === 'number'
              ? existingData.unreadByAdmin
              : 0) + 1,
          welcomeSent: wasWelcomeSent || triggerKey === 'welcome',
          secondReplySent: wasSecondSent || triggerKey === 'secondReply',
          thirdReplySent: wasThirdSent || triggerKey === 'thirdReply',
          fourthReplySent: wasFourthSent || triggerKey === 'fourthReply',
          updatedAt: serverTimestamp(),
        });
      }

      const msgPayload: Record<string, unknown> = {
        sender: 'customer',
        text: trimmed,
        status: 'sent',
        createdAt: serverTimestamp(),
      };

      if (uploadedAudioId && audio) {
        msgPayload.audioId = uploadedAudioId;
        msgPayload.audioMimeType = audio.mimeType.slice(0, 100);
        msgPayload.audioDurationSec = Math.max(
          0,
          Math.min(3600, Math.round(audio.durationSec)),
        );
      }

      if (firstAtt) {
        msgPayload.attachmentName = firstAtt.name.slice(0, 200);
        msgPayload.attachmentKind = firstAtt.kind;
        msgPayload.attachmentSize = Math.max(0, firstAtt.size);
        if (compressedImage) {
          msgPayload.imageDataUrl = compressedImage;
        }
      }

      batch.set(msgRef, msgPayload);
      await batch.commit();
    } catch (error) {
      if (isNetworkUnavailableError(error)) {
        throw error;
      }
      handleFirestoreError(error, OperationType.WRITE, messagesPath);
    }

    // Customer message status lifecycle: ✓ -> ✓✓ -> ○
    window.setTimeout(() => {
      void updateDoc(msgRef, {status: 'delivered'}).catch(() => {});
    }, 550);

    window.setTimeout(() => {
      void updateDoc(msgRef, {status: 'seen'}).catch(() => {});
    }, 1450);

    if (triggerKey) {
      void this.triggerSequence(this.sessionId, triggerKey);
    }

    return {
      id: msgId,
      text: trimmed,
      sender: 'customer',
      timestamp: Date.now(),
      status: 'sent',
      attachments,
      audio,
    };
  }

  private async ensureConversationDoc(): Promise<void> {
    const convPath = `conversations/${this.sessionId}`;
    const convRef = doc(db, 'conversations', this.sessionId);
    try {
      const convSnap = await getDoc(convRef);
      if (!convSnap.exists()) {
        await setDoc(convRef, {
          sessionId: this.sessionId,
          customerLabel: `Customer ${this.sessionId.slice(-4).toUpperCase()}`,
          lastMessageText: '',
          lastSender: 'customer',
          messageCount: 0,
          unreadByAdmin: 0,
          welcomeSent: false,
          secondReplySent: false,
          thirdReplySent: false,
          fourthReplySent: false,
          welcomeCallUsed: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (!isNetworkUnavailableError(error)) {
        handleFirestoreError(error, OperationType.WRITE, convPath);
      }
    }
  }

  private async triggerSequence(
    sessionId: string,
    key: SequenceKey,
  ): Promise<void> {
    try {
      const config = await this.getSequenceConfig(key);
      if (!config.enabled) return;

      const validItems = config.messages.filter((item) =>
        item.type === 'audio'
          ? Boolean(item.audio?.storageId)
          : item.text.trim().length > 0,
      );

      if (validItems.length === 0) return;

      if (key === 'afterCall' || key === 'repeatCall') {
        await this.ensureConversationDoc();
      }

      const convRef = doc(db, 'conversations', sessionId);
      const isCallFollowUp = key === 'afterCall' || key === 'repeatCall';

      validItems.forEach((item, index) => {
        const delayMs = isCallFollowUp ? index * 450 : 600 + index * 550;
        const sendItem = async () => {
          const messagesPath = `conversations/${sessionId}/messages`;
          const idPrefixMap: Record<SequenceKey, string> = {
            welcome: 'wel',
            secondReply: 'seq2',
            thirdReply: 'seq3',
            fourthReply: 'seq4',
            afterCall: 'acall',
            repeatCall: 'rcall',
          };
          const msgId = createSafeId(idPrefixMap[key]);
          const msgRef = doc(db, messagesPath, msgId);

          try {
            const convSnap = await getDoc(convRef);
            if (!convSnap.exists()) return;
            const convData = convSnap.data();
            const prevCount =
              typeof convData.messageCount === 'number'
                ? convData.messageCount
                : 0;

            const batch = writeBatch(db);
            if (item.type === 'audio' && item.audio) {
              batch.set(msgRef, {
                sender: 'welcome',
                text: '',
                status: 'sent',
                audioId: item.audio.storageId,
                audioMimeType: item.audio.mimeType.slice(0, 100),
                audioDurationSec: Math.max(
                  0,
                  Math.min(3600, Math.round(item.audio.durationSec)),
                ),
                createdAt: serverTimestamp(),
              });
              batch.update(convRef, {
                lastMessageText: `Voice message (${Math.max(1, Math.round(item.audio.durationSec))}s)`,
                lastSender: 'welcome',
                messageCount: prevCount + 1,
                updatedAt: serverTimestamp(),
              });
            } else {
              const replyText = item.text.trim().slice(0, 4000);
              batch.set(msgRef, {
                sender: 'welcome',
                text: replyText,
                status: 'sent',
                createdAt: serverTimestamp(),
              });
              batch.update(convRef, {
                lastMessageText: replyText.slice(0, 500),
                lastSender: 'welcome',
                messageCount: prevCount + 1,
                updatedAt: serverTimestamp(),
              });
            }
            await batch.commit();
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, messagesPath);
          }
        };

        if (delayMs === 0) {
          void sendItem();
        } else {
          const timerId = window.setTimeout(() => {
            void sendItem();
          }, delayMs);
          this.sequenceTimers.push(timerId);
        }
      });
    } catch {
      // Do not interrupt customer messaging if auto-reply settings fail
    }
  }

  async sendAdminReply(sessionId: string, text: string): Promise<void> {
    const trimmed = text.trim().slice(0, 4000);
    if (!trimmed) return;

    const convRef = doc(db, 'conversations', sessionId);
    const messagesPath = `conversations/${sessionId}/messages`;
    const msgRef = doc(db, messagesPath, createSafeId('adm'));

    try {
      const convSnap = await getDoc(convRef);
      const prevCount =
        convSnap.exists() && typeof convSnap.data().messageCount === 'number'
          ? convSnap.data().messageCount
          : 0;

      const batch = writeBatch(db);
      batch.set(msgRef, {
        sender: 'remote',
        text: trimmed,
        status: 'sent',
        createdAt: serverTimestamp(),
      });
      if (convSnap.exists()) {
        batch.update(convRef, {
          lastMessageText: trimmed.slice(0, 500),
          lastSender: 'remote',
          messageCount: prevCount + 1,
          unreadByAdmin: 0,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, messagesPath);
    }
  }

  async markConversationRead(sessionId: string): Promise<void> {
    const convPath = `conversations/${sessionId}`;
    try {
      const convRef = doc(db, 'conversations', sessionId);
      const snap = await getDoc(convRef);
      if (snap.exists() && snap.data().unreadByAdmin !== 0) {
        await updateDoc(convRef, {
          unreadByAdmin: 0,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, convPath);
    }
  }

  async clearConversation(sessionId: string): Promise<void> {
    for (const timerId of this.sequenceTimers) {
      window.clearTimeout(timerId);
    }
    this.sequenceTimers = [];

    const messagesPath = `conversations/${sessionId}/messages`;
    try {
      const snap = await getDocs(collection(db, messagesPath));
      const batch = writeBatch(db);
      snap.docs.forEach((d) => {
        batch.delete(d.ref);
      });
      batch.delete(doc(db, 'conversations', sessionId));
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, messagesPath);
    }
  }

  async getSequenceConfig(key: SequenceKey): Promise<WelcomeConfig> {
    const settingsPath = `settings/${key}`;
    const itemsPath = `settings/${key}/items`;
    try {
      const settingsSnap = await getDoc(doc(db, 'settings', key));
      const enabled =
        settingsSnap.exists() && typeof settingsSnap.data().enabled === 'boolean'
          ? settingsSnap.data().enabled
          : true;

      const itemsSnap = await getDocs(
        query(collection(db, itemsPath), orderBy('order', 'asc')),
      );

      const messages: WelcomeMessageItem[] = await Promise.all(
        itemsSnap.docs.map(async (itemDoc) => {
          const d = itemDoc.data();
          const type = d.type === 'audio' ? 'audio' : 'text';
          const text = typeof d.text === 'string' ? d.text : '';
          let audio: WelcomeMessageItem['audio'];

          if (type === 'audio' && typeof d.audioId === 'string' && d.audioId) {
            const mimeType =
              typeof d.mimeType === 'string' ? d.mimeType : 'audio/mpeg';
            let url: string | undefined;
            try {
              url =
                (await resolveFirestoreAudioUrl(d.audioId, mimeType)) ??
                undefined;
            } catch {
              url = undefined;
            }
            audio = {
              storageId: d.audioId,
              fileName:
                typeof d.fileName === 'string' ? d.fileName : 'Audio recording',
              mimeType,
              durationSec:
                typeof d.durationSec === 'number' ? d.durationSec : 1,
              url,
            };
          }

          return {
            id: itemDoc.id,
            type,
            text,
            audio,
          };
        }),
      );

      return {enabled, messages};
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, settingsPath);
    }
  }

  async saveSequenceConfig(
    key: SequenceKey,
    config: WelcomeConfig,
  ): Promise<WelcomeConfig> {
    const settingsPath = `settings/${key}`;
    const itemsPath = `settings/${key}/items`;

    try {
      for (const item of config.messages) {
        if (item.type === 'audio' && item.audio?.storageId) {
          const existingChunks = await getDocs(
            collection(db, `audioFiles/${item.audio.storageId}/chunks`),
          );
          if (existingChunks.empty) {
            const blob = await getAudioBlob(item.audio.storageId);
            if (blob) {
              await uploadAudioToFirestore(
                item.audio.storageId,
                blob,
                item.audio.mimeType,
              );
            }
          }
        }
      }

      const existingItems = await getDocs(collection(db, itemsPath));
      const nextIds = new Set(config.messages.map((m) => m.id));
      const batch = writeBatch(db);

      batch.set(doc(db, 'settings', key), {
        enabled: config.enabled,
        updatedAt: serverTimestamp(),
      });

      existingItems.docs.forEach((d) => {
        if (!nextIds.has(d.id)) {
          batch.delete(d.ref);
        }
      });

      config.messages.forEach((item, index) => {
        const itemRef = doc(db, itemsPath, item.id);
        const payload: Record<string, unknown> = {
          order: index,
          type: item.type,
          text: item.text.slice(0, 4000),
          updatedAt: serverTimestamp(),
        };
        if (item.type === 'audio' && item.audio) {
          payload.audioId = item.audio.storageId;
          payload.fileName = item.audio.fileName.slice(0, 200);
          payload.mimeType = item.audio.mimeType.slice(0, 100);
          payload.durationSec = Math.max(
            0,
            Math.min(3600, Math.round(item.audio.durationSec)),
          );
        }
        batch.set(itemRef, payload);
      });

      await batch.commit();
      return await this.getSequenceConfig(key);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, settingsPath);
    }
  }

  getWelcomeConfig(): Promise<WelcomeConfig> {
    return this.getSequenceConfig('welcome');
  }

  saveWelcomeConfig(config: WelcomeConfig): Promise<WelcomeConfig> {
    return this.saveSequenceConfig('welcome', config);
  }

  getSecondReplyConfig(): Promise<WelcomeConfig> {
    return this.getSequenceConfig('secondReply');
  }

  saveSecondReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig> {
    return this.saveSequenceConfig('secondReply', config);
  }

  getThirdReplyConfig(): Promise<WelcomeConfig> {
    return this.getSequenceConfig('thirdReply');
  }

  saveThirdReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig> {
    return this.saveSequenceConfig('thirdReply', config);
  }

  getFourthReplyConfig(): Promise<WelcomeConfig> {
    return this.getSequenceConfig('fourthReply');
  }

  saveFourthReplyConfig(config: WelcomeConfig): Promise<WelcomeConfig> {
    return this.saveSequenceConfig('fourthReply', config);
  }

  private parseWelcomeCallDoc(data: DocumentData | undefined): WelcomeCallConfig {
    const enabled =
      typeof data?.enabled === 'boolean' ? data.enabled : true;
    const videoId = typeof data?.videoId === 'string' ? data.videoId : '';
    const videoFileName =
      typeof data?.videoFileName === 'string' ? data.videoFileName : '';
    const videoMimeType =
      typeof data?.videoMimeType === 'string' && data.videoMimeType
        ? data.videoMimeType
        : 'video/mp4';
    const videoDurationSec =
      typeof data?.videoDurationSec === 'number' ? data.videoDurationSec : 0;
    const callDurationSec =
      typeof data?.callDurationSec === 'number'
        ? Math.max(5, Math.min(300, Math.round(data.callDurationSec)))
        : 30;
    const ringDurationSec =
      typeof data?.ringDurationSec === 'number'
        ? Math.max(1, Math.min(30, Math.round(data.ringDurationSec)))
        : 5;

    return {
      enabled,
      videoId,
      videoFileName,
      videoMimeType,
      videoDurationSec,
      callDurationSec,
      ringDurationSec,
    };
  }

  async getWelcomeCallConfig(): Promise<WelcomeCallConfig> {
    const path = 'settings/welcomeCall';
    try {
      const snap = await getDoc(doc(db, 'settings', 'welcomeCall'));
      const parsed = this.parseWelcomeCallDoc(
        snap.exists() ? snap.data() : undefined,
      );
      if (parsed.videoId) {
        try {
          parsed.videoUrl =
            (await resolveFirestoreVideoUrl(
              parsed.videoId,
              parsed.videoMimeType,
            )) ?? undefined;
        } catch {
          parsed.videoUrl = undefined;
        }
      }
      return parsed;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  async saveWelcomeCallConfig(
    config: WelcomeCallConfig,
  ): Promise<WelcomeCallConfig> {
    const path = 'settings/welcomeCall';
    const videoId = config.videoId.trim();
    const videoMimeType = (config.videoMimeType || 'video/mp4').slice(0, 100);
    const videoFileName = (config.videoFileName || '').slice(0, 200);
    const videoDurationSec = Math.max(
      0,
      Math.min(3600, Math.round(config.videoDurationSec || 0)),
    );
    const callDurationSec = Math.max(
      5,
      Math.min(300, Math.round(config.callDurationSec || 30)),
    );
    const ringDurationSec = Math.max(
      1,
      Math.min(30, Math.round(config.ringDurationSec || 5)),
    );

    try {
      if (videoId) {
        const existingChunks = await getDocs(
          collection(db, `videoFiles/${videoId}/chunks`),
        );
        if (existingChunks.empty) {
          const blob = await getMediaBlob(videoId);
          if (blob) {
            await uploadVideoToFirestore(videoId, blob, videoMimeType);
          }
        }
      }

      await setDoc(doc(db, 'settings', 'welcomeCall'), {
        enabled: Boolean(config.enabled),
        videoId,
        videoFileName,
        videoMimeType,
        videoDurationSec,
        callDurationSec,
        ringDurationSec,
        updatedAt: serverTimestamp(),
      });

      const saved = await this.getWelcomeCallConfig();
      try {
        const cacheCopy: WelcomeCallConfig = {
          enabled: saved.enabled,
          videoId: saved.videoId,
          videoFileName: saved.videoFileName,
          videoMimeType: saved.videoMimeType,
          videoDurationSec: saved.videoDurationSec,
          callDurationSec: saved.callDurationSec,
          ringDurationSec: saved.ringDurationSec,
        };
        window.localStorage.setItem(
          WELCOME_CALL_CACHE_KEY,
          JSON.stringify(cacheCopy),
        );
      } catch {
        // Ignore storage quota errors
      }
      return saved;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  subscribeWelcomeCallConfig(
    listener: (config: WelcomeCallConfig) => void,
  ): UnsubscribeFn {
    let active = true;
    try {
      const cachedRaw = window.localStorage.getItem(WELCOME_CALL_CACHE_KEY);
      if (cachedRaw) {
        const parsed = this.parseWelcomeCallDoc(
          JSON.parse(cachedRaw) as DocumentData,
        );
        listener(parsed);
        if (parsed.videoId) {
          void resolveFirestoreVideoUrl(parsed.videoId, parsed.videoMimeType)
            .then((url) => {
              if (active && url) {
                listener({...parsed, videoUrl: url});
              }
            })
            .catch(() => {});
        }
      }
    } catch {
      // Ignore malformed cache
    }

    const callRef = doc(db, 'settings', 'welcomeCall');
    const unsub = onSnapshot(
      callRef,
      (snap) => {
        const parsed = this.parseWelcomeCallDoc(
          snap.exists() ? snap.data() : undefined,
        );
        try {
          window.localStorage.setItem(
            WELCOME_CALL_CACHE_KEY,
            JSON.stringify(parsed),
          );
        } catch {
          // Ignore storage quota errors
        }
        listener(parsed);
        if (parsed.videoId) {
          void resolveFirestoreVideoUrl(parsed.videoId, parsed.videoMimeType)
            .then((url) => {
              if (active && url) {
                listener({...parsed, videoUrl: url});
              }
            })
            .catch(() => {});
        }
      },
      () => {
        // Keep cached or default welcome call config if offline
      },
    );

    return () => {
      active = false;
      unsub();
    };
  }

  async hasUsedWelcomeCall(): Promise<boolean> {
    const cacheKey = `${WELCOME_CALL_USED_PREFIX}${this.sessionId}`;
    try {
      if (window.localStorage.getItem(cacheKey) === '1') {
        return true;
      }
    } catch {
      // Ignore storage access errors
    }

    try {
      const snap = await getDoc(doc(db, 'conversations', this.sessionId));
      const used = snap.exists() && Boolean(snap.data().welcomeCallUsed);
      if (used) {
        try {
          window.localStorage.setItem(cacheKey, '1');
        } catch {
          // Ignore storage access errors
        }
      }
      return used;
    } catch {
      return false;
    }
  }

  async markWelcomeCallUsed(): Promise<void> {
    const cacheKey = `${WELCOME_CALL_USED_PREFIX}${this.sessionId}`;
    try {
      window.localStorage.setItem(cacheKey, '1');
    } catch {
      // Ignore storage access errors
    }

    try {
      await this.ensureConversationDoc();
      await updateDoc(doc(db, 'conversations', this.sessionId), {
        welcomeCallUsed: true,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal if offline; localStorage already tracks repeat calls on this browser
    }
  }

  async triggerCallFollowUp(kind: 'afterCall' | 'repeatCall'): Promise<void> {
    await this.triggerSequence(this.sessionId, kind);
  }

  subscribeBrandProfile(
    listener: (profile: BrandProfile) => void,
  ): UnsubscribeFn {
    try {
      const cachedRaw = window.localStorage.getItem(BRAND_CACHE_KEY);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as Partial<BrandProfile>;
        listener({
          displayName:
            typeof parsed.displayName === 'string' ? parsed.displayName : '',
          logoDataUrl:
            typeof parsed.logoDataUrl === 'string' ? parsed.logoDataUrl : '',
          appIconDataUrl:
            typeof parsed.appIconDataUrl === 'string'
              ? parsed.appIconDataUrl
              : '',
        });
      }
    } catch {
      // Ignore malformed cache
    }

    const brandingRef = doc(db, 'settings', 'branding');
    return onSnapshot(
      brandingRef,
      (snap) => {
        const data = snap.exists() ? snap.data() : {};
        const next: BrandProfile = {
          displayName:
            typeof data.displayName === 'string' ? data.displayName : '',
          logoDataUrl:
            typeof data.logoDataUrl === 'string' ? data.logoDataUrl : '',
          appIconDataUrl:
            typeof data.appIconDataUrl === 'string'
              ? data.appIconDataUrl
              : '',
        };
        try {
          window.localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
        listener(next);
      },
      () => {
        // Keep cached or default branding if network/rules prevent read
      },
    );
  }

  async saveBrandProfile(profile: BrandProfile): Promise<BrandProfile> {
    const path = 'settings/branding';
    const displayName = profile.displayName.trim().slice(0, 64);
    let logoDataUrl = profile.logoDataUrl.trim();
    if (logoDataUrl) {
      logoDataUrl = await compressLogoForFirestore(logoDataUrl);
      if (logoDataUrl.length > 500_000) {
        throw new Error('Logo image is too large for Firestore.');
      }
    }

    let appIconDataUrl = (profile.appIconDataUrl || '').trim();
    if (appIconDataUrl) {
      appIconDataUrl = await compressAppIconPngForFirestore(appIconDataUrl);
      if (appIconDataUrl.length > 500_000) {
        throw new Error('App icon image is too large for Firestore.');
      }
    }

    try {
      await setDoc(doc(db, 'settings', 'branding'), {
        displayName,
        logoDataUrl,
        appIconDataUrl,
        updatedAt: serverTimestamp(),
      });
      const saved: BrandProfile = {displayName, logoDataUrl, appIconDataUrl};
      try {
        window.localStorage.setItem(BRAND_CACHE_KEY, JSON.stringify(saved));
      } catch {
        // Ignore storage quota errors
      }
      return saved;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }
}

let activeService: MessagingService | null = null;

export function getMessagingService(): MessagingService {
  if (!activeService) {
    activeService = new FirebaseMessagingService();
  }
  return activeService;
}
