import React, { useEffect, useState } from 'react'
import { User } from 'lucide-react'
import { CloudUserProfile, getLocalAvatarUrl, hasCachedVaultEncryptionKey } from '../lib/supabaseAccount'

interface ProfileAvatarMenuProps {
  profile: CloudUserProfile | null
  signedIn: boolean
  isActive?: boolean
  onOpenProfile: () => void
  onRequestSignIn: () => void
}

function getInitials(profile: CloudUserProfile | null): string {
  if (!profile) return ''
  const f = (profile.first_name || '').trim()
  const l = (profile.last_name || '').trim()
  if (f && l) return `${f[0]}${l[0]}`.toUpperCase()
  if (f) return f.slice(0, 2).toUpperCase()
  const em = (profile.email || '').trim()
  return em ? em.slice(0, 2).toUpperCase() : 'OT'
}

export const ProfileAvatarMenu: React.FC<ProfileAvatarMenuProps> = ({
  profile,
  signedIn,
  isActive = false,
  onOpenProfile,
  onRequestSignIn
}) => {
  const [localAvatar, setLocalAvatar] = useState<string | null>(() => profile?.avatar_url || getLocalAvatarUrl())

  useEffect(() => {
    if (profile?.avatar_url !== undefined) {
      setLocalAvatar(profile.avatar_url || null)
    }
  }, [profile?.avatar_url])

  const effectiveAvatar = profile?.avatar_url ?? localAvatar
  const initials = getInitials(profile)
  const needsVaultUnlock = signedIn && (!hasCachedVaultEncryptionKey() || !profile?.encrypted_keys_blob)

  const ringColor = isActive
    ? '#38bdf8'
    : profile?.is_admin
      ? 'rgba(251, 191, 36, 0.78)'
      : signedIn
        ? 'rgba(46, 232, 165, 0.68)'
        : 'rgba(148, 163, 184, 0.35)'

  return (
    <button
      type="button"
      title={
        signedIn && profile
          ? `${profile.first_name || profile.email}${profile.is_admin ? ' (Owner Dev Mode)' : ''} — Open Profile & Account`
          : 'Sign In / Profile Account'
      }
      onClick={() => {
        if (!signedIn) onRequestSignIn()
        else onOpenProfile()
      }}
      style={{
        position: 'relative',
        width: 30,
        height: 30,
        marginLeft: 2,
        borderRadius: '50%',
        padding: 0,
        cursor: 'pointer',
        border: `1.5px solid ${ringColor}`,
        background: effectiveAvatar
          ? '#070a10'
          : profile?.is_admin
            ? 'linear-gradient(135deg, rgba(251,191,36,0.22), rgba(46,232,165,0.18))'
            : 'linear-gradient(135deg, rgba(46,232,165,0.18), rgba(56,189,248,0.22))',
        color: '#f8fafc',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'visible',
        boxShadow: isActive ? '0 0 12px rgba(56, 189, 248, 0.55)' : undefined,
        transition: 'box-shadow 150ms ease, transform 120ms ease',
        // @ts-expect-error Electron frameless titlebar drag exclusion
        WebkitAppRegion: 'no-drag'
      }}
    >
      <span
        style={{
          width: '100%',
          height: '100%',
          borderRadius: '50%',
          overflow: 'hidden',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 10.5,
          fontWeight: 700,
          letterSpacing: '0.02em'
        }}
      >
        {effectiveAvatar ? (
          <img
            src={effectiveAvatar}
            alt="Profile"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : signedIn ? (
          initials
        ) : (
          <User size={14} style={{ color: '#94a3b8' }} />
        )}
      </span>
      <span
        style={{
          position: 'absolute',
          right: -1,
          bottom: -1,
          width: 8,
          height: 8,
          borderRadius: '50%',
          background: !signedIn ? '#64748b' : needsVaultUnlock ? '#fbbf24' : '#2ee8a5',
          border: '1.5px solid #05070c'
        }}
      />
    </button>
  )
}
