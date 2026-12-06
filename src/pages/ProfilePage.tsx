import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  Bookmark,
  Calendar,
  Camera,
  Check,
  Edit3,
  KeyRound,
  LogOut,
  MapPin,
  MessageCircle,
  MessageSquareText,
  Pencil,
  Phone,
  RotateCcw,
  UserCheck,
  UserPlus,
  UserX,
  Video,
} from 'lucide-react';
import { motion } from 'motion/react';
import { GlassCard } from '@/src/components/ui/GlassCard';
import { GradientButton } from '@/src/components/ui/GradientButton';
import { Avatar } from '@/src/components/ui/Avatar';
import { SmartImage } from '@/src/components/ui/SmartImage';
import { Modal } from '@/src/components/ui/Modal';
import { EmptyState } from '@/src/components/ui/EmptyState';
import { PostCard } from '@/src/components/feed/PostCard';
import { ImageCropModal } from '@/src/components/media/ImageCropModal';
import { TAMI_ICON_STROKE, VerifiedGradientBadge } from '@/src/components/ui/TamiIcons';
import { useAppState } from '@/src/context/AppStateContext';
import { useLanguage } from '@/src/context/LanguageContext';
import { auth } from '@/src/lib/firebase/config';
import { clampName, getUserProfile, normalizeUsername } from '@/src/lib/firebase/authService';
import {
  fetchUserVisiblePosts,
  subscribeUserFollowLists,
} from '@/src/lib/firebase/socialService';
import {
  deleteStorageObjectByPath,
} from '@/src/lib/firebase/storageService';
import { uploadImageToCloudinary } from '@/src/lib/firebase/mediaService';
import type { PostItem, UserProfile } from '@/src/types/tami';
import {
  formatLastSeenLabel,
  subscribeUserPresence,
  type UserPresenceState,
} from '@/src/lib/firebase/presenceService';

type ProfileTab = 'posts' | 'saved' | 'about';

export function ProfilePage() {
  const {
    currentUser,
    viewedProfileId,
    openUserProfile,
    followingIds,
    toggleFollowUser,
    startDirectConversation,
    startCall,
    isAuthenticated,
    logoutSession,
    updateProfile,
    verifiedUsersMap,
    isUserBlocked,
    blockedByUserIds,
    blockUserAccount,
    unblockUserAccount,
    contactAliases,
    resolveDisplayName,
    setAliasForContact,
    removeAliasForContact,
    posts,
    navigate,
    pushToast,
  } = useAppState();
  const { language, dict } = useLanguage();

  const isOtherProfile = Boolean(viewedProfileId && viewedProfileId !== currentUser.id);
  const targetUid = isOtherProfile && viewedProfileId ? viewedProfileId : currentUser.id;
  const isFollowingViewed = isOtherProfile && followingIds.includes(targetUid);
  const isBlockedViewed = isOtherProfile && isUserBlocked(targetUid);
  const isBlockedByTarget = isOtherProfile && blockedByUserIds.includes(targetUid);

  const [profilePresence, setProfilePresence] = useState<UserPresenceState>({
    isOnline: !isOtherProfile,
    inCall: false,
    status: !isOtherProfile ? 'online' : 'unknown',
    lastSeen: null,
    showLastSeen: true,
    presencePrivacy: 'everyone',
  });

  useEffect(() => {
    if (!targetUid || isBlockedByTarget) {
      setProfilePresence({
        isOnline: false,
        inCall: false,
        status: 'unknown',
        lastSeen: null,
        showLastSeen: false,
        presencePrivacy: 'nobody',
      });
      return;
    }
    const unsub = subscribeUserPresence(
      targetUid,
      (pres) => {
        setProfilePresence(pres);
      },
      {
        currentUid: currentUser.id,
        isBlocked: isBlockedViewed,
        isFollower: isFollowingViewed,
      }
    );
    return () => unsub();
  }, [targetUid, currentUser.id, isBlockedViewed, isFollowingViewed, isBlockedByTarget]);

  const [viewedUser, setViewedUser] = useState<UserProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [otherPosts, setOtherPosts] = useState<PostItem[]>([]);
  const [followLists, setFollowLists] = useState<{
    followerIds: string[];
    followingIds: string[];
    followers: UserProfile[];
    following: UserProfile[];
  }>({ followerIds: [], followingIds: [], followers: [], following: [] });

  const [tab, setTab] = useState<ProfileTab>('posts');
  const [editOpen, setEditOpen] = useState(false);
  const [cropMode, setCropMode] = useState<'avatar' | 'cover' | null>(null);
  const [followModalMode, setFollowModalMode] = useState<'followers' | 'following' | null>(null);
  const [aliasEditOpen, setAliasEditOpen] = useState(false);
  const [aliasDraft, setAliasDraft] = useState('');

  const [nameInput, setNameInput] = useState(currentUser.name);
  const [usernameInput, setUsernameInput] = useState(currentUser.username);
  const [bioInput, setBioInput] = useState(currentUser.bio);
  const [locationInput, setLocationInput] = useState(currentUser.location);

  // Load viewed user's profile when inspecting someone else
  useEffect(() => {
    setTab('posts');
    if (!isOtherProfile || !viewedProfileId) {
      setViewedUser(null);
      return;
    }

    if (isBlockedByTarget) {
      setViewedUser(null);
      setLoadingProfile(false);
      return;
    }

    let cancelled = false;
    setLoadingProfile(true);
    getUserProfile(viewedProfileId)
      .then((profile) => {
        if (!cancelled) setViewedUser(profile);
      })
      .catch(() => {
        if (!cancelled) setViewedUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingProfile(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOtherProfile, viewedProfileId, isBlockedByTarget]);

  // Real-time followers & following counts + hydrated user lists
  useEffect(() => {
    if (!targetUid || isBlockedByTarget || targetUid.startsWith('user-')) return;
    return subscribeUserFollowLists(targetUid, setFollowLists);
  }, [targetUid, isBlockedByTarget]);

  // Fetch posts visible to current viewer when inspecting another user's profile
  useEffect(() => {
    if (!isOtherProfile || !viewedProfileId || isBlockedByTarget) return;
    let cancelled = false;
    fetchUserVisiblePosts(
      viewedProfileId,
      isAuthenticated ? currentUser.id : null,
      isFollowingViewed
    )
      .then((list) => {
        if (!cancelled) setOtherPosts(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOtherProfile, viewedProfileId, isAuthenticated, currentUser.id, isFollowingViewed, isBlockedByTarget]);

  const displayedUser = isOtherProfile ? viewedUser : currentUser;

  const userPosts = useMemo(() => {
    if (isOtherProfile) return otherPosts;
    return posts.filter((p) => p.authorId === currentUser.id);
  }, [isOtherProfile, otherPosts, posts, currentUser.id]);

  const savedPosts = useMemo(() => posts.filter((p) => p.isSaved), [posts]);

  const openEditModal = () => {
    setNameInput(currentUser.name);
    setUsernameInput(currentUser.username);
    setBioInput(currentUser.bio);
    setLocationInput(currentUser.location);
    setEditOpen(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim() || !usernameInput.trim()) return;
    await updateProfile({
      name: clampName(nameInput, currentUser.name),
      username: normalizeUsername(usernameInput, currentUser.username),
      bio: bioInput.trim().slice(0, 500),
      location: locationInput.trim(),
    });
    setEditOpen(false);
  };

  const handleSaveCroppedImage = async (blob: Blob, onProgress: (pct: number) => void) => {
    await auth.authStateReady();
    const uid = auth.currentUser?.uid;
    if (!isAuthenticated || !uid) {
      throw new Error('Vui lòng đăng nhập tài khoản thật để tải ảnh lên.');
    }
    const mode = cropMode;
    if (!mode) return;
    if (blob.size > 20 * 1024 * 1024) {
      throw new Error('Ảnh vượt quá giới hạn 20 MB.');
    }
    const oldStoragePath =
      mode === 'avatar' ? currentUser.avatarStoragePath : currentUser.coverStoragePath;
    const fileName = `${mode}-${Date.now()}.jpg`;
    const res = await uploadImageToCloudinary({
      file: blob,
      fileName,
      targetType: mode === 'avatar' ? 'avatar' : 'cover',
      onProgress,
    });
    if (mode === 'avatar') {
      await updateProfile({ avatarUrl: res.secure_url, avatarStoragePath: res.storagePath });
    } else if (mode === 'cover') {
      await updateProfile({ coverUrl: res.secure_url, coverStoragePath: res.storagePath });
    }
    if (oldStoragePath && oldStoragePath !== res.storagePath) {
      await deleteStorageObjectByPath(oldStoragePath);
    }
  };

  if (isOtherProfile && loadingProfile && !displayedUser) {
    return (
      <div className="max-w-4xl py-16 text-center text-sm text-[var(--tami-text-muted)]">
        {dict.common.loading}
      </div>
    );
  }

  if (isOtherProfile && !displayedUser) {
    return (
      <div className="max-w-4xl space-y-4">
        <button
          type="button"
          onClick={() => navigate('chat')}
          className="min-h-[38px] px-4 rounded-full tami-glass-subtle text-xs font-bold inline-flex items-center gap-1.5"
        >
          <ArrowLeft strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
          <span>{dict.common.backToHome}</span>
        </button>
        <EmptyState
          icon={<MessageSquareText strokeWidth={TAMI_ICON_STROKE} className="w-5 h-5" />}
          title="Không tìm thấy hồ sơ người dùng"
          description="Tài khoản này chưa tồn tại hoặc đã bị xóa."
        />
      </div>
    );
  }

  const profileObj = displayedUser || currentUser;
  const profileVerInfo =
    profileObj.verificationStatus === 'verified'
      ? {
          verificationStatus: 'verified' as const,
          verificationType: profileObj.verificationType || 'personal',
          businessLegalName: profileObj.businessLegalName,
        }
      : verifiedUsersMap[profileObj.id];
  const followersDisplayCount =
    followLists.followerIds.length > 0 ? followLists.followerIds.length : profileObj.followersCount;
  const followingDisplayCount =
    followLists.followingIds.length > 0 ? followLists.followingIds.length : profileObj.followingCount;

  const activeFollowUsers =
    followModalMode === 'followers' ? followLists.followers : followLists.following;

  if (isOtherProfile && loadingProfile) {
    return (
      <div className="max-w-4xl py-20 flex flex-col items-center justify-center space-y-3">
        <div className="w-8 h-8 rounded-full border-2 border-[#FF6500] border-t-transparent animate-spin" />
        <p className="text-xs text-[var(--tami-text-muted)]">Đang tải thông tin...</p>
      </div>
    );
  }

  if (isOtherProfile && (isBlockedByTarget || !viewedUser)) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="max-w-2xl mx-auto py-8 sm:py-12 space-y-5 px-4"
      >
        <button
          type="button"
          onClick={() => navigate('chat')}
          className="min-h-[38px] px-4 rounded-full tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--tami-glass)] transition-colors"
        >
          <ArrowLeft strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
          <span>{dict.common.backToHome}</span>
        </button>

        <GlassCard className="p-8 sm:p-12 text-center flex flex-col items-center justify-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-[var(--tami-glass-subtle)] flex items-center justify-center text-[var(--tami-text-muted)] border border-[var(--tami-glass-border)]">
            <UserX strokeWidth={TAMI_ICON_STROKE} className="w-8 h-8" />
          </div>
          <div className="space-y-1.5 max-w-md">
            <h2 className="text-xl font-bold text-[var(--tami-text-primary)]">
              Không tìm thấy tài khoản
            </h2>
            <p className="text-sm text-[var(--tami-text-secondary)] leading-relaxed">
              Liên kết bạn đang truy cập có thể đã bị hỏng hoặc tài khoản này không còn khả dụng trên hệ thống Tami Chat.
            </p>
          </div>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => navigate('chat')}
              className="min-h-[40px] px-5 rounded-xl tami-gradient text-white text-xs font-bold shadow-md hover:brightness-110 active:scale-95 transition-all"
            >
              Về Tin nhắn
            </button>
          </div>
        </GlassCard>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
      className="max-w-4xl space-y-6"
    >
      {isOtherProfile ? (
        <button
          type="button"
          onClick={() => navigate('chat')}
          className="min-h-[38px] px-4 rounded-full tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--tami-glass)] transition-colors"
        >
          <ArrowLeft strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
          <span>{dict.common.backToHome}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => navigate('settings')}
          className="min-h-[38px] px-4 rounded-full tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] inline-flex items-center gap-1.5 hover:bg-[var(--tami-glass)] transition-colors"
        >
          <ArrowLeft strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
          <span>{dict.common.backToSettings}</span>
        </button>
      )}

      {/* Profile Header Card */}
      <GlassCard padding="none" className="overflow-hidden">
        <div className="relative h-44 sm:h-56 group">
          <SmartImage
            src={profileObj.coverUrl}
            alt={profileObj.name}
            className="w-full h-full object-cover"
            fallbackLabel={profileObj.name}
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />

          {!isOtherProfile && isAuthenticated && (
            <button
              type="button"
              onClick={() => setCropMode('cover')}
              className="absolute top-3.5 right-3.5 min-h-[38px] px-3.5 rounded-full bg-black/55 backdrop-blur-md border border-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5 hover:bg-black/75 transition-all active:scale-95"
            >
              <Camera strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
              <span>Đổi ảnh bìa</span>
            </button>
          )}
        </div>

        <div className="p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 -mt-14 sm:-mt-16 mb-4 relative z-10">
            <div className="relative inline-block w-fit">
              <Avatar
                src={profileObj.avatarUrl}
                name={isOtherProfile ? resolveDisplayName(profileObj.id, profileObj.name) : profileObj.name}
                size="xl"
                className="ring-4 ring-[var(--tami-canvas)]"
                showStatus={profilePresence.status !== 'unknown'}
                isOnline={profilePresence.status === 'online'}
              />
              {!isOtherProfile && isAuthenticated && (
                <button
                  type="button"
                  onClick={() => setCropMode('avatar')}
                  aria-label="Đổi ảnh đại diện"
                  title="Đổi ảnh đại diện"
                  className="absolute bottom-0 right-0 w-8 h-8 rounded-full tami-gradient text-white ring-2 ring-[var(--tami-canvas)] flex items-center justify-center shadow-lg hover:scale-105 active:scale-95 transition-transform"
                >
                  <Camera strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {isOtherProfile ? (
                <>
                  <GradientButton
                    size="sm"
                    onClick={() => void toggleFollowUser(profileObj.id)}
                  >
                    {isFollowingViewed ? (
                      <>
                        <UserCheck strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
                        <span>{dict.common.following}</span>
                      </>
                    ) : (
                      <>
                        <UserPlus strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
                        <span>{dict.common.follow}</span>
                      </>
                    )}
                  </GradientButton>

                  <button
                    type="button"
                    onClick={async () => {
                      if (!isAuthenticated) {
                        pushToast('Vui lòng đăng nhập để nhắn tin.', 'warning');
                        navigate('login');
                        return;
                      }
                      try {
                        await startDirectConversation(profileObj);
                      } catch (err: any) {
                        pushToast(
                          err?.message || 'Không thể mở cuộc trò chuyện với người dùng này.',
                          'error'
                        );
                      }
                    }}
                    className="min-h-[40px] px-4 rounded-full tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] hover:bg-[var(--tami-glass)] inline-flex items-center gap-1.5 whitespace-nowrap transition-all active:scale-95"
                  >
                    <MessageCircle strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4 text-[var(--tami-accent-text)]" />
                    <span>Nhắn tin</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void startCall(
                        profileObj.id,
                        profileObj.name,
                        false,
                        undefined,
                        profileObj.avatarUrl
                      )
                    }
                    aria-label="Gọi thoại"
                    title="Gọi thoại"
                    className="w-10 h-10 rounded-full tami-glass-subtle text-[var(--tami-text-secondary)] hover:text-[var(--tami-text-primary)] flex items-center justify-center transition-all active:scale-95"
                  >
                    <Phone strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      void startCall(
                        profileObj.id,
                        resolveDisplayName(profileObj.id, profileObj.name),
                        true,
                        undefined,
                        profileObj.avatarUrl
                      )
                    }
                    aria-label="Gọi video"
                    title="Gọi video"
                    className="w-10 h-10 rounded-full tami-glass-subtle text-[var(--tami-text-secondary)] hover:text-[var(--tami-text-primary)] flex items-center justify-center transition-all active:scale-95"
                  >
                    <Video strokeWidth={TAMI_ICON_STROKE} className="w-4 h-4" />
                  </button>

                  {isAuthenticated && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setAliasDraft(contactAliases[profileObj.id]?.alias || '');
                          setAliasEditOpen((v) => !v);
                        }}
                        aria-label="Đặt tên gợi nhớ riêng"
                        title="Tên gợi nhớ (chỉ mình bạn thấy)"
                        className="min-h-[40px] px-3 rounded-full tami-glass-subtle text-xs font-bold text-[var(--tami-text-secondary)] hover:text-[var(--tami-accent-text)] inline-flex items-center gap-1.5 transition-all"
                      >
                        <Pencil strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                        <span>Tên gợi nhớ</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (isBlockedViewed) {
                            void unblockUserAccount(profileObj.id);
                          } else {
                            void blockUserAccount(profileObj.id);
                          }
                        }}
                        className={`min-h-[40px] px-3 rounded-full text-xs font-bold inline-flex items-center gap-1.5 transition-all ${
                          isBlockedViewed
                            ? 'bg-emerald-500/15 text-emerald-500 hover:bg-emerald-500/25'
                            : 'bg-red-500/12 text-red-500 hover:bg-red-500/20'
                        }`}
                      >
                        <Ban strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                        <span>{isBlockedViewed ? 'Bỏ chặn' : 'Chặn'}</span>
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  {!isAuthenticated ? (
                    <button
                      type="button"
                      onClick={() => navigate('login')}
                      className="min-h-[40px] px-4 rounded-xl tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] hover:bg-[var(--tami-glass)] whitespace-nowrap transition-colors"
                    >
                      {dict.nav.login}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={logoutSession}
                      className="min-h-[40px] px-4 rounded-xl tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] hover:bg-[var(--tami-glass)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <LogOut strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                      <span>{dict.nav.logout}</span>
                    </button>
                  )}
                  <GradientButton size="sm" onClick={openEditModal}>
                    <Edit3 strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                    <span>{dict.profile.editProfile}</span>
                  </GradientButton>
                </>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <h1 className="text-2xl font-bold text-[var(--tami-text-primary)] flex items-center gap-2 flex-wrap">
                <span>
                  {isOtherProfile
                    ? resolveDisplayName(profileObj.id, profileObj.name)
                    : profileObj.name}
                </span>
                {profileVerInfo?.verificationStatus === 'verified' && (
                  <VerifiedGradientBadge
                    type={profileVerInfo.verificationType || 'personal'}
                    size={20}
                    businessName={profileVerInfo.businessLegalName}
                  />
                )}
              </h1>
              {isOtherProfile && contactAliases[profileObj.id]?.alias && (
                <p className="text-xs text-[var(--tami-accent-text)] font-semibold mt-0.5">
                  Tên gợi nhớ riêng · Tên gốc: {profileObj.name}
                </p>
              )}
              <p className="text-sm text-[var(--tami-text-muted)] flex flex-wrap items-center gap-1.5">
                <span>
                  @{profileObj.username} · {profileObj.roleLabel}
                </span>
                {profileVerInfo?.verificationStatus === 'verified' &&
                profileVerInfo.verificationType === 'business' &&
                profileVerInfo.businessLegalName
                  ? ` · ${profileVerInfo.businessLegalName}`
                  : ''}
                {isOtherProfile && (() => {
                  const label = formatLastSeenLabel(profilePresence, language);
                  if (!label || profilePresence.status === 'unknown') return null;
                  return (
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                        profilePresence.status === 'online'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : profilePresence.status === 'busy'
                            ? 'bg-amber-500/15 text-amber-500'
                            : 'tami-glass-subtle text-[var(--tami-text-muted)]'
                      }`}
                    >
                      {label}
                    </span>
                  );
                })()}
              </p>
            </div>

            {isOtherProfile && aliasEditOpen && (
              <div className="p-3 rounded-2xl tami-glass-subtle flex flex-wrap items-center gap-2 max-w-md">
                <input
                  type="text"
                  value={aliasDraft}
                  onChange={(e) => setAliasDraft(e.target.value)}
                  maxLength={60}
                  placeholder={`Đặt tên gợi nhớ cho ${profileObj.name}...`}
                  className="flex-1 min-w-[180px] min-h-[38px] px-3 rounded-xl tami-glass text-xs text-[var(--tami-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#FF6500]"
                />
                <button
                  type="button"
                  onClick={async () => {
                    await setAliasForContact(profileObj.id, aliasDraft);
                    setAliasEditOpen(false);
                  }}
                  className="min-h-[38px] px-3 rounded-xl tami-gradient text-white text-xs font-bold inline-flex items-center gap-1"
                >
                  <Check strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                  <span>Lưu</span>
                </button>
                {contactAliases[profileObj.id] && (
                  <button
                    type="button"
                    onClick={async () => {
                      await removeAliasForContact(profileObj.id);
                      setAliasDraft('');
                      setAliasEditOpen(false);
                    }}
                    className="min-h-[38px] px-3 rounded-xl tami-glass text-xs font-bold text-[var(--tami-text-secondary)] inline-flex items-center gap-1"
                  >
                    <RotateCcw strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                    <span>Khôi phục tên gốc</span>
                  </button>
                )}
              </div>
            )}

            <p className="text-sm sm:text-[15px] text-[var(--tami-text-secondary)] leading-relaxed max-w-2xl">
              {profileObj.bio}
            </p>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-[var(--tami-text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                <span>{profileObj.location}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Calendar strokeWidth={TAMI_ICON_STROKE} className="w-3.5 h-3.5" />
                <span>
                  {dict.profile.joinedLabel} {profileObj.joinedAt}
                </span>
              </span>
            </div>

            <div className="pt-3 border-t border-[var(--tami-divider)] flex items-center gap-6 text-sm tabular-nums">
              <span>
                <strong className="font-bold text-[var(--tami-text-primary)]">
                  {userPosts.length}
                </strong>{' '}
                <span className="text-[var(--tami-text-muted)]">{dict.common.posts}</span>
              </span>

              <button
                type="button"
                onClick={() => setFollowModalMode('followers')}
                className="hover:underline text-left"
              >
                <strong className="font-bold text-[var(--tami-text-primary)]">
                  {followersDisplayCount}
                </strong>{' '}
                <span className="text-[var(--tami-text-muted)]">{dict.common.followers}</span>
              </button>

              <button
                type="button"
                onClick={() => setFollowModalMode('following')}
                className="hover:underline text-left"
              >
                <strong className="font-bold text-[var(--tami-text-primary)]">
                  {followingDisplayCount}
                </strong>{' '}
                <span className="text-[var(--tami-text-muted)]">{dict.common.following}</span>
              </button>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* Profile Tabs */}
      <div className="inline-flex items-center gap-1 p-1 rounded-xl tami-glass-subtle">
        {(
          [
            { id: 'posts', label: dict.profile.tabPosts },
            ...(!isOtherProfile ? [{ id: 'saved' as ProfileTab, label: dict.profile.tabSaved }] : []),
            { id: 'about', label: dict.profile.tabAbout },
          ] as Array<{ id: ProfileTab; label: string }>
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[36px] px-4 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                active
                  ? 'bg-[var(--tami-canvas-elevated)] text-[var(--tami-text-primary)] border border-[var(--tami-glass-specular)] shadow-sm'
                  : 'text-[var(--tami-text-secondary)] hover:text-[var(--tami-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {tab === 'posts' &&
        (userPosts.length === 0 ? (
          <EmptyState
            icon={<MessageSquareText strokeWidth={TAMI_ICON_STROKE} className="w-5 h-5" />}
            title={dict.profile.emptyPostsTitle}
            description={
              isOtherProfile
                ? 'Người dùng này chưa có bài viết công khai hoặc bài viết dành cho người theo dõi.'
                : dict.profile.emptyPostsDesc
            }
            actionLabel={dict.profile.goToHome}
            onAction={() => navigate('chat')}
          />
        ) : (
          <div className="space-y-4">
            {userPosts.map((post) => (
              <PostCard key={post.id} post={post} />
            ))}
          </div>
        ))}

      {tab === 'saved' && !isOtherProfile &&
        (savedPosts.length === 0 ? (
          <EmptyState
            icon={<Bookmark strokeWidth={TAMI_ICON_STROKE} className="w-5 h-5" />}
            title={dict.profile.emptySavedTitle}
            description={dict.profile.emptySavedDesc}
            actionLabel={dict.profile.goToHome}
            onAction={() => navigate('chat')}
          />
        ) : (
          <div className="space-y-4">
            {savedPosts.map((post) => (
              <PostCard key={post.id} post={post} />
            ))}
          </div>
        ))}

      {tab === 'about' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <GlassCard padding="md" className="space-y-3">
            <h2 className="text-base font-bold text-[var(--tami-text-primary)]">
              {dict.profile.aboutBio}
            </h2>
            <p className="text-sm text-[var(--tami-text-secondary)] leading-relaxed">
              {profileObj.bio}
            </p>
            <div className="pt-2 border-t border-[var(--tami-divider)] text-xs text-[var(--tami-text-muted)] space-y-1">
              <p>
                {dict.profile.aboutLocation}: {profileObj.location}
              </p>
              <p>
                {dict.profile.joinedLabel}: {profileObj.joinedAt} · {userPosts.length}{' '}
                {dict.common.posts}
              </p>
            </div>
          </GlassCard>

          <GlassCard padding="md" className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-bold text-emerald-500">ECDH P-256 · AES-GCM 256</p>
                <h2 className="text-base font-bold text-[var(--tami-text-primary)]">
                  {dict.profile.aboutDevicesTitle}
                </h2>
              </div>
              <KeyRound strokeWidth={TAMI_ICON_STROKE} className="w-5 h-5 text-[#FFB300] shrink-0" />
            </div>
            <p className="text-sm text-[var(--tami-text-secondary)] leading-relaxed">
              {dict.profile.aboutDevicesDesc}
            </p>
            <div className="pt-1">
              <button
                type="button"
                onClick={() => navigate('chat')}
                className="min-h-[38px] px-4 rounded-xl tami-glass-subtle text-xs font-bold text-[var(--tami-text-primary)] hover:border-[#FF6500] transition-colors"
              >
                {dict.profile.manageSyncBtn}
              </button>
            </div>
          </GlassCard>
        </div>
      )}

      {/* Interactive Image Cropper for Avatar / Cover */}
      <ImageCropModal
        open={cropMode !== null}
        onClose={() => setCropMode(null)}
        title={cropMode === 'avatar' ? 'Cập nhật ảnh đại diện' : 'Cập nhật ảnh bìa hồ sơ'}
        aspectRatio={cropMode === 'avatar' ? 1 : 16 / 5}
        circleMask={cropMode === 'avatar'}
        outputWidth={cropMode === 'avatar' ? 640 : 1440}
        initialImageUrl={
          cropMode === 'avatar'
            ? currentUser.avatarUrl || null
            : cropMode === 'cover'
              ? currentUser.coverUrl || null
              : null
        }
        onSaveCropped={handleSaveCroppedImage}
      />

      {/* Followers / Following Users Modal */}
      <Modal
        open={followModalMode !== null}
        onClose={() => setFollowModalMode(null)}
        title={followModalMode === 'followers' ? 'Người theo dõi' : 'Đang theo dõi'}
        maxWidthClass="max-w-md"
      >
        {activeFollowUsers.length === 0 ? (
          <p className="text-sm text-[var(--tami-text-muted)] text-center py-8">
            {followModalMode === 'followers'
              ? 'Chưa có người theo dõi nào.'
              : 'Chưa theo dõi tài khoản nào.'}
          </p>
        ) : (
          <div className="divide-y divide-[var(--tami-divider)] max-h-80 overflow-y-auto">
            {activeFollowUsers.map((person) => {
              const isSelf = person.id === currentUser.id;
              const isFol = followingIds.includes(person.id);
              return (
                <div
                  key={person.id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setFollowModalMode(null);
                      openUserProfile(person.id);
                    }}
                    className="flex items-center gap-3 min-w-0 text-left group"
                  >
                    <Avatar
                      src={person.avatarUrl}
                      name={resolveDisplayName(person.id, person.name)}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[var(--tami-text-primary)] group-hover:text-[var(--tami-accent-text)] truncate">
                        {resolveDisplayName(person.id, person.name)}
                      </p>
                      <p className="text-xs text-[var(--tami-text-muted)] truncate">
                        @{person.username}
                      </p>
                    </div>
                  </button>
                  {!isSelf && isAuthenticated && (
                    <button
                      type="button"
                      onClick={() => void toggleFollowUser(person.id)}
                      className={`min-h-[32px] px-3 rounded-xl text-xs font-bold shrink-0 ${
                        isFol
                          ? 'tami-glass-subtle text-[var(--tami-text-secondary)]'
                          : 'tami-gradient text-white'
                      }`}
                    >
                      {isFol ? dict.common.following : dict.common.follow}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Edit Profile Modal */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={dict.profile.editModalTitle}
      >
        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[var(--tami-text-secondary)]">
              {dict.profile.fieldName}
            </label>
            <input
              type="text"
              required
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              className="w-full min-h-[42px] px-3.5 rounded-xl tami-glass-subtle text-sm text-[var(--tami-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#FF6500]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[var(--tami-text-secondary)]">
              {dict.profile.fieldUsername}
            </label>
            <input
              type="text"
              required
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
              className="w-full min-h-[42px] px-3.5 rounded-xl tami-glass-subtle text-sm text-[var(--tami-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#FF6500]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[var(--tami-text-secondary)]">
              {dict.profile.fieldLocation}
            </label>
            <input
              type="text"
              value={locationInput}
              onChange={(e) => setLocationInput(e.target.value)}
              className="w-full min-h-[42px] px-3.5 rounded-xl tami-glass-subtle text-sm text-[var(--tami-text-primary)] focus:outline-none focus:ring-2 focus:ring-[#FF6500]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-[var(--tami-text-secondary)]">
              {dict.profile.fieldBio}
            </label>
            <textarea
              rows={3}
              value={bioInput}
              onChange={(e) => setBioInput(e.target.value)}
              className="w-full p-3.5 rounded-xl tami-glass-subtle text-sm text-[var(--tami-text-primary)] resize-none focus:outline-none focus:ring-2 focus:ring-[#FF6500]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditOpen(false)}
              className="min-h-[40px] px-4 rounded-xl tami-glass-subtle text-xs font-bold text-[var(--tami-text-secondary)]"
            >
              {dict.common.cancel}
            </button>
            <GradientButton type="submit" size="sm">
              {dict.common.save}
            </GradientButton>
          </div>
        </form>
      </Modal>
    </motion.div>
  );
}
