/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {useEffect, useState} from 'react';
import {AnimatePresence, MotionConfig} from 'motion/react';
import {AdminPage} from './components/AdminPage';
import {ChatHeader} from './components/ChatHeader';
import {InstallPromptPopup} from './components/InstallPromptPopup';
import {MessageInput} from './components/MessageInput';
import {MessageList} from './components/MessageList';
import {OfflineBanner} from './components/OfflineBanner';
import {useChat} from './hooks/useChat';
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {usePWAInstall} from './hooks/usePWAInstall';
import {getMessagingService} from './services/messagingService';
import type {BrandProfile, WelcomeCallConfig} from './types/chat';
import {applyDynamicPwaBranding} from './utils/pwaBranding';

export default function App() {
  const {messages, isLoading, isSending, sendMessage} = useChat();
  const isOnline = useOnlineStatus();
  const {
    isInstalled,
    platform,
    isPopupOpen,
    showInstructions,
    dismissPopup,
    triggerInstall,
  } = usePWAInstall();
  const [isAdminOpen, setIsAdminOpen] = useState(false);
  const [brandProfile, setBrandProfile] = useState<BrandProfile>({
    displayName: '',
    logoDataUrl: '',
    appIconDataUrl: '',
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

  useEffect(() => {
    const service = getMessagingService();
    const unsubBrand = service.subscribeBrandProfile((profile) => {
      setBrandProfile(profile);
      void applyDynamicPwaBranding(profile);
    });
    const unsubCall = service.subscribeWelcomeCallConfig((config) => {
      setWelcomeCallConfig(config);
    });
    return () => {
      unsubBrand();
      unsubCall();
    };
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-[100dvh] w-full bg-[#080A0D] text-[#F3F5F8] flex justify-center overflow-hidden">
        <main className="w-full max-w-4xl h-full bg-[#0B0D11] md:border-x md:border-white/[0.07] flex flex-col relative">
          <ChatHeader
            isOnline={isOnline}
            brandProfile={brandProfile}
            welcomeCallConfig={welcomeCallConfig}
            onOpenAdmin={() => setIsAdminOpen(true)}
          />

          <OfflineBanner isOnline={isOnline} />

          <MessageList messages={messages} isLoading={isLoading} />

          <MessageInput onSend={sendMessage} isSending={isSending} />

          <InstallPromptPopup
            isOpen={isPopupOpen && !isAdminOpen}
            showInstructions={showInstructions}
            platform={platform}
            appIconUrl={brandProfile.appIconDataUrl}
            appName={brandProfile.displayName}
            onDismiss={dismissPopup}
            onAddToHome={triggerInstall}
          />
        </main>

        <AnimatePresence>
          {isAdminOpen && (
            <AdminPage
              isOnline={isOnline}
              isInstalled={isInstalled}
              brandProfile={brandProfile}
              onClose={() => setIsAdminOpen(false)}
            />
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
