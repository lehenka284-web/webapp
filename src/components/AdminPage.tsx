import React, {useEffect, useRef, useState} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  ArrowLeft,
  Check,
  ImagePlus,
  LogIn,
  LogOut,
  MessageSquare,
  SendHorizontal,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  User as UserIcon,
  Video,
} from 'lucide-react';
import {motion} from 'motion/react';
import {
  ADMIN_EMAIL,
  auth,
  googleProvider,
  isAdminUser,
  isFirebaseConfigured,
} from '../config/firebase';
import {
  compressAppIconPngForFirestore,
  compressLogoForFirestore,
} from '../services/firebaseMedia';
import {
  deleteMediaBlob,
  probeVideoDuration,
  saveMediaBlob,
} from '../services/mediaStorage';
import {getMessagingService} from '../services/messagingService';
import type {
  BrandProfile,
  ChatMessage,
  ConversationSummary,
  SequenceKey,
  WelcomeCallConfig,
  WelcomeConfig,
} from '../types/chat';
import {AutoReplySetupCard} from './AutoReplySetupCard';
import {MessageBubble} from './MessageBubble';

interface AdminPageProps {
  isOnline: boolean;
  isInstalled: boolean;
  brandProfile: BrandProfile;
  onClose: () => void;
}

function formatTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

export const AdminPage: React.FC<AdminPageProps> = ({
  isOnline,
  isInstalled,
  brandProfile,
  onClose,
}) => {
  const [authUser, setAuthUser] = useState<User | null>(() => auth.currentUser);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    null,
  );
  const [threadMessages, setThreadMessages] = useState<ChatMessage[]>([]);
  const [replyText, setReplyText] = useState('');
  const [isSendingReply, setIsSendingReply] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const [brandName, setBrandName] = useState(brandProfile.displayName);
  const [brandLogoUrl, setBrandLogoUrl] = useState(brandProfile.logoDataUrl);
  const [brandAppIconUrl, setBrandAppIconUrl] = useState(
    brandProfile.appIconDataUrl,
  );
  const [brandDirty, setBrandDirty] = useState(false);
  const [isSavingBrand, setIsSavingBrand] = useState(false);
  const [brandSaved, setBrandSaved] = useState(false);
  const [brandError, setBrandError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const appIconInputRef = useRef<HTMLInputElement | null>(null);

  const [activeSetupTab, setActiveSetupTab] = useState<
    'welcome' | 'secondReply' | 'thirdReply' | 'fourthReply'
  >('welcome');
  const [activeCallReplyTab, setActiveCallReplyTab] = useState<
    'afterCall' | 'repeatCall'
  >('afterCall');
  const [sequenceConfigs, setSequenceConfigs] = useState<
    Record<SequenceKey, WelcomeConfig>
  >({
    welcome: {enabled: true, messages: []},
    secondReply: {enabled: true, messages: []},
    thirdReply: {enabled: true, messages: []},
    fourthReply: {enabled: true, messages: []},
    afterCall: {enabled: true, messages: []},
    repeatCall: {enabled: true, messages: []},
  });

  const [welcomeCallConfig, setWelcomeCallConfig] = useState<WelcomeCallConfig>(
    {
      enabled: true,
      videoId: '',
      videoFileName: '',
      videoMimeType: 'video/mp4',
      videoDurationSec: 0,
      callDurationSec: 30,
      ringDurationSec: 5,
    },
  );
  const [callDirty, setCallDirty] = useState(false);
  const [isSavingCall, setIsSavingCall] = useState(false);
  const [callSaved, setCallSaved] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  const threadBottomRef = useRef<HTMLDivElement | null>(null);

  const isAdmin = isAdminUser(authUser);
  const firebaseReady = isFirebaseConfigured();

  useEffect(() => {
    if (!brandDirty) {
      setBrandName(brandProfile.displayName);
      setBrandLogoUrl(brandProfile.logoDataUrl);
      setBrandAppIconUrl(brandProfile.appIconDataUrl);
    }
  }, [brandProfile, brandDirty]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Load conversations, 1st message welcome setup, and 2nd message setup from Firebase
  useEffect(() => {
    if (!isAdmin) return;
    const service = getMessagingService();

    const unsubConversations = service.subscribeConversations((list) => {
      setConversations(list);
      setSelectedSessionId((prev) => {
        if (prev && list.some((c) => c.sessionId === prev)) {
          return prev;
        }
        return list[0]?.sessionId ?? null;
      });
    });

    const keys: SequenceKey[] = [
      'welcome',
      'secondReply',
      'thirdReply',
      'fourthReply',
      'afterCall',
      'repeatCall',
    ];
    keys.forEach((key) => {
      void service
        .getSequenceConfig(key)
        .then((cfg) =>
          setSequenceConfigs((prev) => ({
            ...prev,
            [key]: cfg,
          })),
        )
        .catch(() => {});
    });

    void service
      .getWelcomeCallConfig()
      .then((cfg) => {
        setWelcomeCallConfig(cfg);
        setCallDirty(false);
      })
      .catch(() => {});

    return () => {
      unsubConversations();
    };
  }, [isAdmin]);

  // Subscribe to selected customer thread in real time
  useEffect(() => {
    if (!isAdmin || !selectedSessionId) {
      setThreadMessages([]);
      return;
    }

    const service = getMessagingService();
    const unsubMessages = service.subscribeConversationMessages(
      selectedSessionId,
      (msgs) => {
        setThreadMessages(msgs);
        window.requestAnimationFrame(() => {
          threadBottomRef.current?.scrollIntoView({behavior: 'smooth'});
        });
      },
    );

    void service.markConversationRead(selectedSessionId).catch(() => {});

    return () => {
      unsubMessages();
    };
  }, [isAdmin, selectedSessionId]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google sign-in failed.',
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setConversations([]);
    setSelectedSessionId(null);
    setThreadMessages([]);
  };

  const handleReplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || !selectedSessionId || isSendingReply) return;

    setIsSendingReply(true);
    try {
      await getMessagingService().sendAdminReply(selectedSessionId, trimmed);
      setReplyText('');
    } finally {
      setIsSendingReply(false);
    }
  };

  const handleClearSelected = async () => {
    if (!selectedSessionId) return;
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    await getMessagingService().clearConversation(selectedSessionId);
    setConfirmClear(false);
  };

  const handleLogoFileChange = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setBrandError('Please select a valid image file (PNG, JPG, WebP).');
      return;
    }
    setBrandError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      void compressLogoForFirestore(reader.result).then((compressed) => {
        setBrandLogoUrl(compressed);
        setBrandDirty(true);
      });
    };
    reader.readAsDataURL(file);
  };

  const handleAppIconFileChange = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setBrandError('Please select a valid image file (PNG, JPG, WebP).');
      return;
    }
    setBrandError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      void compressAppIconPngForFirestore(reader.result).then((compressed) => {
        setBrandAppIconUrl(compressed);
        setBrandDirty(true);
      });
    };
    reader.readAsDataURL(file);
  };

  const handleSaveBrandProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingBrand) return;
    setIsSavingBrand(true);
    setBrandError(null);
    try {
      const saved = await getMessagingService().saveBrandProfile({
        displayName: brandName,
        logoDataUrl: brandLogoUrl,
        appIconDataUrl: brandAppIconUrl,
      });
      setBrandName(saved.displayName);
      setBrandLogoUrl(saved.logoDataUrl);
      setBrandAppIconUrl(saved.appIconDataUrl);
      setBrandDirty(false);
      setBrandSaved(true);
      window.setTimeout(() => setBrandSaved(false), 1800);
    } catch (err) {
      setBrandError(
        err instanceof Error ? err.message : 'Failed to save name & logo.',
      );
    } finally {
      setIsSavingBrand(false);
    }
  };

  const persistWelcomeCallConfig = async (next: WelcomeCallConfig) => {
    setIsSavingCall(true);
    setCallError(null);
    try {
      const saved = await getMessagingService().saveWelcomeCallConfig(next);
      setWelcomeCallConfig(saved);
      setCallDirty(false);
      setCallSaved(true);
      window.setTimeout(() => setCallSaved(false), 1800);
    } catch (err) {
      setCallError(
        err instanceof Error
          ? err.message
          : 'Failed to save Welcome Call setup.',
      );
    } finally {
      setIsSavingCall(false);
    }
  };

  const handleWelcomeVideoSelected = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.type.startsWith('video/')) {
      setCallError('Please select a valid video file (MP4, WebM, MOV).');
      return;
    }
    if (file.size > 45 * 1024 * 1024) {
      setCallError('Video file is too large (max ~45 MB for Firebase).');
      return;
    }

    setCallError(null);
    const rawId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const videoId = `wcall_${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

    if (welcomeCallConfig.videoId) {
      void deleteMediaBlob(welcomeCallConfig.videoId);
    }

    const localUrl = await saveMediaBlob(videoId, file);
    const durationSec = await probeVideoDuration(localUrl);

    const nextConfig: WelcomeCallConfig = {
      ...welcomeCallConfig,
      videoId,
      videoFileName: file.name,
      videoMimeType: file.type || 'video/mp4',
      videoDurationSec: durationSec,
      videoUrl: localUrl,
    };

    setWelcomeCallConfig(nextConfig);
    await persistWelcomeCallConfig(nextConfig);
  };

  const handleRemoveWelcomeVideo = async () => {
    if (welcomeCallConfig.videoId) {
      void deleteMediaBlob(welcomeCallConfig.videoId);
    }
    const nextConfig: WelcomeCallConfig = {
      ...welcomeCallConfig,
      videoId: '',
      videoFileName: '',
      videoMimeType: 'video/mp4',
      videoDurationSec: 0,
      videoUrl: undefined,
    };
    setWelcomeCallConfig(nextConfig);
    await persistWelcomeCallConfig(nextConfig);
  };

  const totalUnread = conversations.reduce(
    (sum, c) => sum + c.unreadByAdmin,
    0,
  );

  const countActiveItems = (cfg: WelcomeConfig) =>
    cfg.messages.filter((m) =>
      m.type === 'audio' ? Boolean(m.audio?.storageId) : m.text.trim().length > 0,
    ).length;

  const setupTabs: Array<{
    key: 'welcome' | 'secondReply' | 'thirdReply' | 'fourthReply';
    tabLabel: string;
    title: string;
    subtitle: string;
    storagePrefix: string;
  }> = [
    {
      key: 'welcome',
      tabLabel: '1st Message',
      title: '1st Message Welcome Setup',
      subtitle: "Sent automatically after customer's 1st message",
      storagePrefix: 'wel',
    },
    {
      key: 'secondReply',
      tabLabel: '2nd Message',
      title: '2nd Message Voice & Text Setup',
      subtitle: "Sent automatically after customer's 2nd message",
      storagePrefix: 'seq2',
    },
    {
      key: 'thirdReply',
      tabLabel: '3rd Message',
      title: '3rd Message Voice & Text Setup',
      subtitle: "Sent automatically after customer's 3rd message",
      storagePrefix: 'seq3',
    },
    {
      key: 'fourthReply',
      tabLabel: '4th Message',
      title: '4th Message Voice & Text Setup',
      subtitle: "Sent automatically after customer's 4th message",
      storagePrefix: 'seq4',
    },
  ];

  const activeSetupMeta =
    setupTabs.find((tab) => tab.key === activeSetupTab) ?? setupTabs[0];

  const callReplyTabs: Array<{
    key: 'afterCall' | 'repeatCall';
    tabLabel: string;
    title: string;
    subtitle: string;
    storagePrefix: string;
  }> = [
    {
      key: 'afterCall',
      tabLabel: 'After 1st Call (30s)',
      title: 'After 1st Call Auto-Reply',
      subtitle:
        'Sent immediately when the 1st 30s welcome call auto-disconnects',
      storagePrefix: 'acall',
    },
    {
      key: 'repeatCall',
      tabLabel: 'On Repeat Call (2nd+)',
      title: 'Repeat Call Auto-Disconnect Reply',
      subtitle:
        'Sent immediately when a returning visitor taps Video Call again',
      storagePrefix: 'rcall',
    },
  ];

  const activeCallReplyMeta =
    callReplyTabs.find((tab) => tab.key === activeCallReplyTab) ??
    callReplyTabs[0];

  return (
    <motion.div
      initial={{opacity: 0, y: 12}}
      animate={{opacity: 1, y: 0}}
      exit={{opacity: 0, y: 12}}
      transition={{duration: 0.2, ease: [0.16, 1, 0.3, 1]}}
      className="fixed inset-0 z-40 bg-[#080A0D] flex justify-center overflow-hidden"
    >
      <div className="w-full max-w-5xl h-full bg-[#0B0D11] md:border-x md:border-white/[0.08] flex flex-col">
        {/* Admin Header */}
        <header className="shrink-0 bg-[#11141B] border-b border-white/[0.08] pt-[env(safe-area-inset-top)]">
          <div className="h-14 px-4 sm:px-6 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to Chat"
                className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-xl text-[#9CA3AF] hover:text-[#F3F5F8] hover:bg-white/[0.06] transition-colors"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-base font-semibold text-[#F3F5F8] truncate">
                Admin Page
              </h1>
            </div>

            {isAdmin && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="min-h-[40px] px-3.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-xs font-medium text-[#D1D5DB] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </header>

        {/* Auth Gate or Admin Workspace */}
        {!authReady ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="w-6 h-6 rounded-full border-2 border-white/15 border-t-emerald-400 animate-spin" />
          </div>
        ) : !isAdmin ? (
          <div className="flex-1 overflow-y-auto flex items-center justify-center p-6">
            <div className="w-full max-w-sm rounded-2xl bg-[#13161D] border border-white/[0.08] p-6 text-center space-y-4">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-[#F3F5F8]">
                  Admin Verification
                </h2>
                <p className="mt-1.5 text-xs text-[#9CA3AF] leading-relaxed">
                  Sign in with your authorized Google account to view customer
                  messages in Firebase, reply live, and manage auto-reply setup.
                </p>
              </div>

              {authUser && !isAdmin && (
                <div className="rounded-xl bg-amber-500/12 border border-amber-500/25 p-3 text-xs text-amber-200 space-y-2">
                  <p>
                    Signed in as <strong>{authUser.email}</strong>, which is not
                    the authorized admin ({ADMIN_EMAIL}).
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="underline font-medium"
                  >
                    Switch account
                  </button>
                </div>
              )}

              {authError && (
                <div className="rounded-xl bg-rose-500/12 border border-rose-500/25 p-3 text-xs text-rose-200">
                  {authError}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={isSigningIn}
                className="w-full min-h-[46px] rounded-xl bg-[#0099FF] hover:bg-[#19A5FF] disabled:opacity-50 text-sm font-semibold text-white flex items-center justify-center gap-2 transition-colors"
              >
                <LogIn className="w-4 h-4" />
                <span>
                  {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto chat-scroll p-4 sm:p-6 space-y-6">
            {/* Status Summary Grid */}
            <section
              aria-label="Firebase overview"
              className="grid grid-cols-2 sm:grid-cols-4 gap-3"
            >
              <div className="rounded-2xl bg-[#13161D] border border-white/[0.08] p-4">
                <p className="text-xs text-[#9CA3AF]">Customers</p>
                <p className="mt-1 text-2xl font-semibold text-[#F3F5F8] tabular-nums">
                  {conversations.length}
                </p>
              </div>
              <div className="rounded-2xl bg-[#13161D] border border-white/[0.08] p-4">
                <p className="text-xs text-[#9CA3AF]">Unread Messages</p>
                <p className="mt-1 text-2xl font-semibold text-[#F3F5F8] tabular-nums">
                  {totalUnread}
                </p>
              </div>
              <div className="rounded-2xl bg-[#13161D] border border-white/[0.08] p-4">
                <p className="text-xs text-[#9CA3AF]">Network / PWA</p>
                <p className="mt-1 text-sm font-medium text-[#F3F5F8]">
                  {isOnline ? 'Online' : 'Offline'} ·{' '}
                  {isInstalled ? 'Installed' : 'Browser'}
                </p>
              </div>
              <div className="rounded-2xl bg-[#13161D] border border-white/[0.08] p-4">
                <p className="text-xs text-[#9CA3AF]">Firebase Sync</p>
                <p className="mt-1 text-sm font-medium text-emerald-400">
                  {firebaseReady ? 'Connected' : 'Pending'}
                </p>
              </div>
            </section>

            {/* Header Name & Profile Logo Setup */}
            <section className="rounded-2xl bg-[#13161D] border border-white/[0.08] overflow-hidden">
              <div className="px-4 py-3.5 border-b border-white/[0.08]">
                <h2 className="text-sm font-semibold text-[#F3F5F8]">
                  Header Name, Profile Logo & App Icon
                </h2>
                <p className="mt-0.5 text-xs text-[#9CA3AF]">
                  Saved in Firebase for the chat header and the Add to Home
                  Screen app icon
                </p>
              </div>

              <form
                onSubmit={(e) => void handleSaveBrandProfile(e)}
                className="p-4 space-y-4"
              >
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    handleLogoFileChange(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={appIconInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    handleAppIconFileChange(e.target.files);
                    e.target.value = '';
                  }}
                />

                {brandError && (
                  <div className="rounded-xl bg-amber-500/12 border border-amber-500/25 px-3 py-2 text-xs text-amber-200">
                    {brandError}
                  </div>
                )}

                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <div className="flex items-center gap-3.5 shrink-0">
                    <div className="w-16 h-16 rounded-full bg-[#1B202B] border border-white/[0.12] overflow-hidden flex items-center justify-center text-[#9CA3AF] shrink-0">
                      {brandLogoUrl ? (
                        <img
                          src={brandLogoUrl}
                          alt={brandName || 'Profile logo preview'}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <UserIcon className="w-7 h-7 stroke-[1.6]" />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => logoInputRef.current?.click()}
                        className="min-h-[40px] px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] text-xs sm:text-sm font-medium text-[#F3F5F8] flex items-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <ImagePlus className="w-4 h-4 text-[#0099FF]" />
                        <span>
                          {brandLogoUrl ? 'Change Profile Logo' : 'Profile Logo'}
                        </span>
                      </button>

                      {brandLogoUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setBrandLogoUrl('');
                            setBrandDirty(true);
                          }}
                          className="min-h-[40px] px-3 rounded-xl bg-white/[0.05] hover:bg-rose-500/15 hover:text-rose-300 text-xs font-medium text-[#9CA3AF] transition-colors whitespace-nowrap"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 min-w-0">
                    <label
                      htmlFor="brand-display-name"
                      className="block text-xs font-medium text-[#9CA3AF] mb-1.5"
                    >
                      Header Name
                    </label>
                    <input
                      id="brand-display-name"
                      type="text"
                      maxLength={64}
                      value={brandName}
                      onChange={(e) => {
                        setBrandName(e.target.value);
                        setBrandDirty(true);
                      }}
                      placeholder="Messages"
                      className="w-full min-h-[44px] rounded-xl bg-[#181C25] border border-white/[0.08] px-3.5 text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-[#0099FF]/60"
                    />
                  </div>
                </div>

                {/* Home Screen App Icon (Add to Home Screen) */}
                <div className="pt-3 border-t border-white/[0.07] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-14 h-14 rounded-2xl bg-[#1B202B] border border-white/[0.12] overflow-hidden flex items-center justify-center text-emerald-400 shrink-0">
                      {brandAppIconUrl ? (
                        <img
                          src={brandAppIconUrl}
                          alt="Home screen app icon preview"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Smartphone className="w-6 h-6 stroke-[1.7]" />
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="text-xs sm:text-sm font-medium text-[#F3F5F8]">
                        Home Screen App Icon
                      </p>
                      <p className="text-xs text-[#9CA3AF]">
                        Shown on phone home screen when visitors tap Add to Home
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => appIconInputRef.current?.click()}
                      className="min-h-[40px] px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] text-xs sm:text-sm font-medium text-[#F3F5F8] flex items-center gap-1.5 transition-colors whitespace-nowrap"
                    >
                      <ImagePlus className="w-4 h-4 text-emerald-400" />
                      <span>
                        {brandAppIconUrl
                          ? 'Change App Icon'
                          : 'Upload App Icon'}
                      </span>
                    </button>

                    {brandAppIconUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setBrandAppIconUrl('');
                          setBrandDirty(true);
                        }}
                        className="min-h-[40px] px-3 rounded-xl bg-white/[0.05] hover:bg-rose-500/15 hover:text-rose-300 text-xs font-medium text-[#9CA3AF] transition-colors whitespace-nowrap"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isSavingBrand}
                    className={`min-h-[44px] px-4 rounded-xl text-xs sm:text-sm font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap ${
                      brandDirty
                        ? 'bg-[#0099FF] hover:bg-[#19A5FF]'
                        : 'bg-emerald-600 hover:bg-emerald-500'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>
                      {isSavingBrand
                        ? 'Saving...'
                        : brandSaved
                          ? 'Saved to Firebase'
                          : 'Save Name & Logos'}
                    </span>
                  </button>
                </div>
              </form>
            </section>

            {/* Customer Conversations & Live Admin Reply */}
            <section className="rounded-2xl bg-[#13161D] border border-white/[0.08] overflow-hidden">
              <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-[#F3F5F8]">
                  Customer Messages
                </h2>
                {selectedSessionId && (
                  <button
                    type="button"
                    onClick={() => void handleClearSelected()}
                    onBlur={() => setConfirmClear(false)}
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                      confirmClear
                        ? 'bg-rose-600 text-white hover:bg-rose-500'
                        : 'bg-white/[0.06] text-[#D1D5DB] hover:bg-white/[0.1]'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>
                      {confirmClear ? 'Confirm Delete' : 'Delete Chat'}
                    </span>
                  </button>
                )}
              </div>

              {conversations.length === 0 ? (
                <div className="px-4 py-10 text-center text-sm text-[#9CA3AF]">
                  No customer messages in Firebase yet.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 min-h-[360px]">
                  <div className="md:col-span-4 border-b md:border-b-0 md:border-r border-white/[0.08] max-h-[220px] md:max-h-[420px] overflow-y-auto chat-scroll divide-y divide-white/[0.06]">
                    {conversations.map((conv) => {
                      const isSelected = conv.sessionId === selectedSessionId;
                      return (
                        <button
                          key={conv.sessionId}
                          type="button"
                          onClick={() => setSelectedSessionId(conv.sessionId)}
                          className={`w-full text-left px-4 py-3 flex items-start justify-between gap-2 transition-colors ${
                            isSelected
                              ? 'bg-white/[0.08]'
                              : 'hover:bg-white/[0.04]'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <MessageSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                              <span className="text-xs font-semibold text-[#F3F5F8] truncate">
                                {conv.customerLabel}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-[#9CA3AF] truncate">
                              {conv.lastMessageText || 'Empty'}
                            </p>
                          </div>

                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                              {formatTime(conv.updatedAt)}
                            </span>
                            {conv.unreadByAdmin > 0 && (
                              <span className="px-1.5 py-0.5 rounded-full bg-[#0099FF] text-[10px] font-semibold text-white tabular-nums">
                                {conv.unreadByAdmin}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="md:col-span-8 flex flex-col bg-[#0B0D11]/60">
                    <div className="flex-1 max-h-[340px] overflow-y-auto chat-scroll p-4 space-y-3">
                      {threadMessages.map((msg) => (
                        <MessageBubble key={msg.id} message={msg} />
                      ))}
                      <div ref={threadBottomRef} className="h-px" />
                    </div>

                    <form
                      onSubmit={handleReplySubmit}
                      className="p-3 border-t border-white/[0.08] bg-[#101319] flex items-center gap-2"
                    >
                      <label htmlFor="admin-reply-input" className="sr-only">
                        Reply to customer
                      </label>
                      <input
                        id="admin-reply-input"
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder="Write a reply to this customer..."
                        className="flex-1 min-h-[44px] rounded-xl bg-[#181C25] border border-white/[0.08] px-3.5 text-sm text-[#F3F5F8] placeholder:text-[#6B7280] focus:outline-none focus:border-[#0099FF]/60"
                      />
                      <button
                        type="submit"
                        disabled={!replyText.trim() || isSendingReply}
                        aria-label="Send admin reply"
                        className="min-h-[44px] px-4 rounded-xl bg-[#0099FF] hover:bg-[#19A5FF] disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium flex items-center gap-2 shrink-0 transition-colors"
                      >
                        <SendHorizontal className="w-4 h-4" />
                        <span className="hidden sm:inline">Reply</span>
                      </button>
                    </form>
                  </div>
                </div>
              )}
            </section>

            {/* 1st, 2nd, 3rd & 4th Message Auto-Reply Setup */}
            <section className="rounded-2xl bg-[#13161D] border border-white/[0.08] overflow-hidden">
              <div className="p-2 bg-[#101319] border-b border-white/[0.08] grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {setupTabs.map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveSetupTab(tab.key)}
                    className={`min-h-[42px] px-3 rounded-xl text-xs sm:text-sm font-medium transition-colors whitespace-nowrap truncate ${
                      activeSetupTab === tab.key
                        ? 'bg-[#1D2330] text-[#F3F5F8] shadow-sm border border-white/[0.08]'
                        : 'text-[#9CA3AF] hover:text-[#F3F5F8]'
                    }`}
                  >
                    {tab.tabLabel} ({countActiveItems(sequenceConfigs[tab.key])})
                  </button>
                ))}
              </div>

              <AutoReplySetupCard
                key={activeSetupMeta.key}
                title={activeSetupMeta.title}
                subtitle={activeSetupMeta.subtitle}
                config={sequenceConfigs[activeSetupMeta.key]}
                storagePrefix={activeSetupMeta.storagePrefix}
                onSave={async (next) => {
                  const saved = await getMessagingService().saveSequenceConfig(
                    activeSetupMeta.key,
                    next,
                  );
                  setSequenceConfigs((prev) => ({
                    ...prev,
                    [activeSetupMeta.key]: saved,
                  }));
                  return saved;
                }}
              />
            </section>

            {/* Welcome Video Call Setup */}
            <section className="rounded-2xl bg-[#13161D] border border-white/[0.08] overflow-hidden">
              <div className="px-4 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Video className="w-4 h-4 text-emerald-400 shrink-0" />
                    <h2 className="text-sm font-semibold text-[#F3F5F8]">
                      Welcome Call Setup
                    </h2>
                  </div>
                  <p className="mt-0.5 text-xs text-[#9CA3AF]">
                    Rings 5s on 1st call, plays saved video for 30s, then
                    auto-disconnects &amp; sends follow-up reply
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={welcomeCallConfig.enabled}
                  aria-label="Enable Welcome Video Call"
                  onClick={() => {
                    const next = {
                      ...welcomeCallConfig,
                      enabled: !welcomeCallConfig.enabled,
                    };
                    setWelcomeCallConfig(next);
                    void persistWelcomeCallConfig(next);
                  }}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${
                    welcomeCallConfig.enabled
                      ? 'bg-emerald-600'
                      : 'bg-white/[0.14]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      welcomeCallConfig.enabled
                        ? 'translate-x-6'
                        : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="p-4 space-y-4">
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleWelcomeVideoSelected(e.target.files);
                    e.target.value = '';
                  }}
                />

                {callError && (
                  <div className="rounded-xl bg-amber-500/12 border border-amber-500/25 px-3 py-2 text-xs text-amber-200">
                    {callError}
                  </div>
                )}

                {welcomeCallConfig.videoId && welcomeCallConfig.videoUrl ? (
                  <div className="rounded-xl bg-[#181C25] border border-white/[0.08] p-3 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-medium text-[#F3F5F8] truncate">
                          {welcomeCallConfig.videoFileName || 'Welcome Video'}
                        </p>
                        <p className="text-xs text-[#9CA3AF] tabular-nums">
                          Saved in Firebase · Duration{' '}
                          {welcomeCallConfig.videoDurationSec}s
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => videoInputRef.current?.click()}
                          disabled={isSavingCall}
                          className="min-h-[36px] px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-xs font-medium text-[#F3F5F8] transition-colors"
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRemoveWelcomeVideo()}
                          disabled={isSavingCall}
                          aria-label="Remove welcome video"
                          className="min-h-[36px] min-w-[36px] rounded-lg flex items-center justify-center text-[#9CA3AF] hover:text-rose-400 hover:bg-white/[0.06] transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <video
                      src={welcomeCallConfig.videoUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="w-full max-h-60 rounded-xl bg-black object-contain"
                    />
                  </div>
                ) : (
                  <div className="rounded-xl bg-[#181C25] border border-dashed border-white/[0.14] p-5 text-center space-y-3">
                    <p className="text-xs sm:text-sm text-[#9CA3AF]">
                      {welcomeCallConfig.videoId
                        ? 'Loading saved welcome video from Firebase...'
                        : 'Upload a welcome video file to play automatically when a customer makes their 1st video call.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => videoInputRef.current?.click()}
                      disabled={isSavingCall}
                      className="min-h-[44px] px-4 mx-auto rounded-xl bg-[#0099FF] hover:bg-[#19A5FF] disabled:opacity-50 text-xs sm:text-sm font-semibold text-white inline-flex items-center gap-2 transition-colors"
                    >
                      <Upload className="w-4 h-4" />
                      <span>
                        {isSavingCall
                          ? 'Uploading to Firebase...'
                          : 'Upload Welcome Video'}
                      </span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="welcome-call-ring-sec"
                      className="block text-xs font-medium text-[#9CA3AF] mb-1.5"
                    >
                      Ring Time Before Answer (seconds)
                    </label>
                    <input
                      id="welcome-call-ring-sec"
                      type="number"
                      min={1}
                      max={30}
                      value={welcomeCallConfig.ringDurationSec}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 5;
                        setWelcomeCallConfig((prev) => ({
                          ...prev,
                          ringDurationSec: Math.max(1, Math.min(30, val)),
                        }));
                        setCallDirty(true);
                      }}
                      className="w-full min-h-[42px] rounded-xl bg-[#181C25] border border-white/[0.08] px-3.5 text-sm text-[#F3F5F8] tabular-nums focus:outline-none focus:border-emerald-500/60"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="welcome-call-duration-sec"
                      className="block text-xs font-medium text-[#9CA3AF] mb-1.5"
                    >
                      Auto-Disconnect Timer (seconds)
                    </label>
                    <input
                      id="welcome-call-duration-sec"
                      type="number"
                      min={5}
                      max={300}
                      value={welcomeCallConfig.callDurationSec}
                      onChange={(e) => {
                        const val = Number(e.target.value) || 30;
                        setWelcomeCallConfig((prev) => ({
                          ...prev,
                          callDurationSec: Math.max(5, Math.min(300, val)),
                        }));
                        setCallDirty(true);
                      }}
                      className="w-full min-h-[42px] rounded-xl bg-[#181C25] border border-white/[0.08] px-3.5 text-sm text-[#F3F5F8] tabular-nums focus:outline-none focus:border-emerald-500/60"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isSavingCall}
                    onClick={() =>
                      void persistWelcomeCallConfig(welcomeCallConfig)
                    }
                    className={`min-h-[42px] px-4 rounded-xl text-xs sm:text-sm font-semibold text-white flex items-center gap-2 transition-colors whitespace-nowrap ${
                      callDirty
                        ? 'bg-[#0099FF] hover:bg-[#19A5FF]'
                        : 'bg-emerald-600 hover:bg-emerald-500'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>
                      {isSavingCall
                        ? 'Saving to Firebase...'
                        : callSaved
                          ? 'Saved to Firebase'
                          : 'Save Call Settings'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Call Auto-Reply Sub-Tabs (After 1st Call & Repeat Call) */}
              <div className="border-t border-white/[0.08]">
                <div className="p-2 bg-[#101319] border-b border-white/[0.08] grid grid-cols-2 gap-1.5">
                  {callReplyTabs.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setActiveCallReplyTab(tab.key)}
                      className={`min-h-[42px] px-3 rounded-xl text-xs sm:text-sm font-medium transition-colors whitespace-nowrap truncate ${
                        activeCallReplyTab === tab.key
                          ? 'bg-[#1D2330] text-[#F3F5F8] shadow-sm border border-white/[0.08]'
                          : 'text-[#9CA3AF] hover:text-[#F3F5F8]'
                      }`}
                    >
                      {tab.tabLabel} ({countActiveItems(sequenceConfigs[tab.key])})
                    </button>
                  ))}
                </div>

                <AutoReplySetupCard
                  key={activeCallReplyMeta.key}
                  title={activeCallReplyMeta.title}
                  subtitle={activeCallReplyMeta.subtitle}
                  config={sequenceConfigs[activeCallReplyMeta.key]}
                  storagePrefix={activeCallReplyMeta.storagePrefix}
                  onSave={async (next) => {
                    const saved =
                      await getMessagingService().saveSequenceConfig(
                        activeCallReplyMeta.key,
                        next,
                      );
                    setSequenceConfigs((prev) => ({
                      ...prev,
                      [activeCallReplyMeta.key]: saved,
                    }));
                    return saved;
                  }}
                />
              </div>
            </section>
          </div>
        )}
      </div>
    </motion.div>
  );
};
