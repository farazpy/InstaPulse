import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  LogIn,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from './lib/firebase';
import {
  AccountStatus,
  AccountTask,
  ActivityLog,
  InstagramAccount,
  LogCategory,
  LogSeverity,
  OAuthFlow,
  TaskOperationType,
} from './types';
import {
  buildAccountAvatarDataUri,
  formatOperationLabel,
  selectRunnableTasksForFleet,
} from './utils/accountEngine';
import { ErrorBoundary } from './components/ErrorBoundary';
import {
  DASHBOARD_SECTION_TITLES,
  DashboardSection,
  SidebarNav,
} from './components/SidebarNav';
import { AccountFleetPanel } from './components/AccountFleetPanel';
import { PublishingPanel } from './components/PublishingPanel';
import { AutomationPanel } from './components/AutomationPanel';
import { InboxInsightsPanel } from './components/InboxInsightsPanel';
import { MetaOAuthSetupPanel } from './components/MetaOAuthSetupPanel';
import { SessionVaultPanel } from './components/SessionVaultPanel';
import { TaskQueuePanel } from './components/TaskQueuePanel';
import { ActivityLogPanel } from './components/ActivityLogPanel';
import { PythonArchitecturePanel } from './components/PythonArchitecturePanel';

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeSection, setActiveSection] = useState<DashboardSection>('accounts');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [accounts, setAccounts] = useState<InstagramAccount[]>([]);
  const [tasks, setTasks] = useState<AccountTask[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [activeWorkspaceAccountId, setActiveWorkspaceAccountId] = useState<string>('');
  const [focusedVaultAccount, setFocusedVaultAccount] =
    useState<InstagramAccount | null>(null);
  const [inboxMediaId, setInboxMediaId] = useState<string>('');

  const [isWorkerActive, setIsWorkerActive] = useState(true);
  const [authBannerError, setAuthBannerError] = useState('');
  const [isOAuthLaunching, setIsOAuthLaunching] = useState(false);

  const executingTaskIdsRef = useRef<Set<string>>(new Set());
  const oauthPollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Track Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Keep activeWorkspaceAccountId aligned with available accounts
  useEffect(() => {
    if (accounts.length === 0) {
      if (activeWorkspaceAccountId) setActiveWorkspaceAccountId('');
      return;
    }
    if (!accounts.some((a) => a.id === activeWorkspaceAccountId)) {
      setActiveWorkspaceAccountId(accounts[0].id);
    }
  }, [accounts, activeWorkspaceAccountId]);

  useEffect(() => {
    return () => {
      if (oauthPollTimerRef.current) {
        clearInterval(oauthPollTimerRef.current);
        oauthPollTimerRef.current = null;
      }
    };
  }, []);

  // Attach Firestore real-time listeners when authenticated
  useEffect(() => {
    if (!authReady || !currentUser) return;

    const accountsQuery = query(
      collection(db, 'accounts'),
      where('ownerId', '==', currentUser.uid)
    );
    const unsubAccounts = onSnapshot(
      accountsQuery,
      (snapshot) => {
        const docs: InstagramAccount[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<InstagramAccount, 'id'>),
        }));
        setAccounts(docs);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'accounts')
    );

    const tasksQuery = query(
      collection(db, 'tasks'),
      where('ownerId', '==', currentUser.uid)
    );
    const unsubTasks = onSnapshot(
      tasksQuery,
      (snapshot) => {
        const docs: AccountTask[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<AccountTask, 'id'>),
        }));
        setTasks(docs);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tasks')
    );

    const logsQuery = query(
      collection(db, 'logs'),
      where('ownerId', '==', currentUser.uid)
    );
    const unsubLogs = onSnapshot(
      logsQuery,
      (snapshot) => {
        const docs: ActivityLog[] = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ActivityLog, 'id'>),
        }));
        setLogs(docs);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'logs')
    );

    return () => {
      unsubAccounts();
      unsubTasks();
      unsubLogs();
    };
  }, [authReady, currentUser]);

  const appendLog = useCallback(
    async (params: {
      accountId: string;
      accountUsername: string;
      category: LogCategory;
      severity: LogSeverity;
      message: string;
      metadata: string;
    }) => {
      const logId = `log_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      const entry: ActivityLog = {
        id: logId,
        ownerId: currentUser?.uid || 'local_preview',
        accountId: params.accountId,
        accountUsername: params.accountUsername.slice(0, 64),
        category: params.category,
        severity: params.severity,
        message: params.message.slice(0, 512),
        metadata: params.metadata.slice(0, 512),
      };

      if (currentUser) {
        try {
          await setDoc(doc(db, 'logs', logId), {
            ownerId: currentUser.uid,
            accountId: entry.accountId,
            accountUsername: entry.accountUsername,
            category: entry.category,
            severity: entry.severity,
            message: entry.message,
            metadata: entry.metadata,
            createdAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `logs/${logId}`);
        }
      } else {
        setLogs((prev) => [entry, ...prev.slice(0, 99)]);
      }
    },
    [currentUser]
  );

  // Persist an Official Meta API Account (from Dual OAuth popup or Tester Token)
  const saveOfficialMetaAccount = useCallback(
    async (data: {
      username?: string;
      fullName?: string;
      avatarUrl?: string;
      followers?: number;
      following?: number;
      postsCount?: number;
      status?: string;
      oauthFlow?: string;
      igUserId?: string;
      fbPageId?: string;
      accountType?: string;
      grantedScopes?: string;
      deviceModel?: string;
      encryptedSession: string;
      sessionValidUntil: string;
    }) => {
      const resolvedUsername = (
        data.username || 'ig_business_user'
      ).toLowerCase();
      const existing = accounts.find(
        (a) =>
          (data.igUserId && a.igUserId === String(data.igUserId)) ||
          a.username.toLowerCase() === resolvedUsername
      );
      const accountId =
        existing?.id ||
        `acc_meta_${resolvedUsername.replace(
          /[^a-zA-Z0-9_-]/g,
          '_'
        )}_${Date.now().toString(36)}`;
      const resolvedFullName = (
        data.fullName || `@${resolvedUsername}`
      ).slice(0, 120);
      const resolvedAvatar =
        data.avatarUrl &&
        typeof data.avatarUrl === 'string' &&
        data.avatarUrl.startsWith('http')
          ? data.avatarUrl.slice(0, 2000)
          : buildAccountAvatarDataUri(resolvedUsername);

      const resolvedFlow: OAuthFlow =
        data.oauthFlow === 'facebook_login' || Boolean(data.fbPageId)
          ? 'facebook_login'
          : 'instagram_login';

      const newAccount: InstagramAccount = {
        id: accountId,
        ownerId: currentUser?.uid || 'local_preview',
        username: resolvedUsername,
        fullName: resolvedFullName,
        avatarUrl: resolvedAvatar,
        followers: Number(data.followers) || 0,
        following: Number(data.following) || 0,
        postsCount: Number(data.postsCount) || 0,
        status: (data.status as AccountStatus) || 'authorized',
        authProvider: 'official_meta',
        oauthFlow: resolvedFlow,
        igUserId: String(data.igUserId || '').slice(0, 128),
        fbPageId: String(data.fbPageId || '').slice(0, 128),
        accountType: String(data.accountType || 'BUSINESS').slice(0, 64),
        grantedScopes: String(data.grantedScopes || '').slice(0, 1024),
        proxyUrl: '',
        deviceModel: String(
          data.deviceModel ||
            (resolvedFlow === 'facebook_login'
              ? 'Official Meta Graph API (Facebook Login)'
              : 'Official Meta Graph API (Instagram Login)')
        ).slice(0, 120),
        encryptedSession: data.encryptedSession,
        sessionValidUntil: data.sessionValidUntil,
        concurrencyLimit: 4,
        rateLimitRemaining: 200,
        challengeType: 'none',
        lastSyncAt: new Date().toISOString(),
      };

      if (currentUser) {
        try {
          const { id: _unused, ...firestorePayload } = newAccount;
          await setDoc(doc(db, 'accounts', accountId), {
            ...firestorePayload,
            ownerId: currentUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(
            err,
            OperationType.CREATE,
            `accounts/${accountId}`
          );
        }
      } else {
        setAccounts((prev) => {
          const filtered = prev.filter((a) => a.id !== accountId);
          return [newAccount, ...filtered];
        });
      }

      setActiveWorkspaceAccountId(accountId);

      await appendLog({
        accountId,
        accountUsername: newAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: `Connected @${newAccount.username} via ${
          resolvedFlow === 'facebook_login'
            ? 'Facebook Login OAuth 2.0'
            : 'Instagram Login OAuth 2.0'
        } and sealed 60-day token with AES-256-GCM.`,
        metadata: `IG ID ${newAccount.igUserId} · Scopes: ${
          (newAccount.grantedScopes || '').split(',').filter(Boolean).length
        }`,
      });
    },
    [accounts, currentUser, appendLog]
  );

  // Listen for Dual Official Meta OAuth 2.0 Popup postMessage events
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!event.data || typeof event.data !== 'object') return;
      if (event.data.type === 'INSTAGRAM_OAUTH_SUCCESS') {
        setAuthBannerError('');
        setIsOAuthLaunching(false);
        const incomingList =
          Array.isArray(event.data.accounts) && event.data.accounts.length > 0
            ? event.data.accounts
            : event.data.account
            ? [event.data.account]
            : [];
        for (const accPayload of incomingList) {
          await saveOfficialMetaAccount(accPayload);
        }
      } else if (event.data.type === 'INSTAGRAM_OAUTH_ERROR') {
        setIsOAuthLaunching(false);
        setAuthBannerError(
          String(
            event.data.error ||
              'Official Meta OAuth authorization was not completed.'
          )
        );
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [saveOfficialMetaAccount]);

  const handleGoogleSignIn = async () => {
    setAuthBannerError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      setAuthBannerError(
        err instanceof Error ? err.message : 'Google Sign-In popup closed.'
      );
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAccounts([]);
    setTasks([]);
    setLogs([]);
  };

  // Launch Dual Official Meta OAuth 2.0 Popup Flow (Instagram Login or Facebook Login)
  const handleConnectWithOAuth = async (flow: OAuthFlow = 'instagram_login') => {
    setAuthBannerError('');
    setIsOAuthLaunching(true);

    const callbackPath =
      flow === 'facebook_login'
        ? '/auth/facebook/callback'
        : '/auth/instagram/callback';
    const redirectUri = `${window.location.origin}${callbackPath}`;

    // Open popup synchronously inside user click to satisfy strict browser popup blockers
    const popup = window.open(
      'about:blank',
      'meta_oauth_popup',
      'width=640,height=760,menubar=no,toolbar=no,location=yes,status=yes'
    );

    try {
      const resp = await fetch(
        `/api/meta/oauth/url?provider=${encodeURIComponent(
          flow
        )}&redirect_uri=${encodeURIComponent(redirectUri)}`,
        { credentials: 'include' }
      );
      const data = await resp.json();
      if (!resp.ok || !data.url) {
        if (popup && !popup.closed) popup.close();
        setIsOAuthLaunching(false);
        setActiveSection('oauth_setup');
        const errMsg =
          data.error ||
          'Configure your Meta App ID & Secret in OAuth & Webhooks before launching authorization, or use a Tester Access Token.';
        setAuthBannerError(errMsg);
        return;
      }

      if (popup && !popup.closed) {
        popup.location.href = data.url;
      } else {
        window.open(
          data.url,
          'meta_oauth_popup',
          'width=640,height=760,menubar=no,toolbar=no,location=yes,status=yes'
        );
      }

      if (oauthPollTimerRef.current) {
        clearInterval(oauthPollTimerRef.current);
      }
      if (popup) {
        oauthPollTimerRef.current = setInterval(() => {
          if (popup.closed) {
            if (oauthPollTimerRef.current) {
              clearInterval(oauthPollTimerRef.current);
              oauthPollTimerRef.current = null;
            }
            setIsOAuthLaunching(false);
          }
        }, 500);
      } else {
        setIsOAuthLaunching(false);
      }
    } catch (err: unknown) {
      if (popup && !popup.closed) popup.close();
      setIsOAuthLaunching(false);
      setAuthBannerError(
        err instanceof Error ? err.message : 'Failed to initiate OAuth flow.'
      );
    }
  };

  // Connect Official Meta Account via Development Mode / Tester Access Token
  const handleConnectWithOfficialToken = async (params: {
    accessToken: string;
    oauthFlow?: OAuthFlow;
    grantedScopes: string[];
  }) => {
    setAuthBannerError('');
    const resp = await fetch('/api/meta/connect-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(
        data.error || 'Failed to verify Official Meta Access Token'
      );
    }
    const list =
      Array.isArray(data.accounts) && data.accounts.length > 0
        ? data.accounts
        : [data];
    for (const accPayload of list) {
      await saveOfficialMetaAccount(accPayload);
    }
  };

  // Refresh Official Meta Long-Lived OAuth Token (60 days)
  const handleRefreshOfficialToken = async (account: InstagramAccount) => {
    const resp = await fetch('/api/meta/token/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        encryptedSession: account.encryptedSession,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Token refresh failed');
    }

    const nowIso = new Date().toISOString();
    if (currentUser) {
      try {
        await updateDoc(doc(db, 'accounts', account.id), {
          status: 'authorized',
          encryptedSession: data.encryptedSession,
          sessionValidUntil: data.sessionValidUntil,
          lastSyncAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                status: 'authorized',
                encryptedSession: data.encryptedSession,
                sessionValidUntil: data.sessionValidUntil,
                lastSyncAt: nowIso,
              }
            : a
        )
      );
    }

    if (focusedVaultAccount?.id === account.id) {
      setFocusedVaultAccount((prev) =>
        prev
          ? {
              ...prev,
              status: 'authorized',
              encryptedSession: data.encryptedSession,
              sessionValidUntil: data.sessionValidUntil,
              lastSyncAt: nowIso,
            }
          : null
      );
    }

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'meta_oauth',
      severity: 'success',
      message:
        data.message ||
        `Refreshed 60-day long-lived OAuth token for @${account.username}.`,
      metadata: `Valid until ${data.sessionValidUntil.slice(0, 10)}`,
    });
  };

  // Sync Profile directly with Meta Graph API
  const handleSyncOfficialProfile = async (account: InstagramAccount) => {
    const resp = await fetch('/api/meta/profile/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        encryptedSession: account.encryptedSession,
        fallbackUserId: account.igUserId,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to sync profile with Meta');
    }

    const prof = data.profile || {};
    const updatedUsername =
      prof.username && !prof.username.startsWith('ig_')
        ? prof.username
        : account.username;
    const updatedFullName = prof.fullName || account.fullName;
    const updatedAvatar =
      prof.avatarUrl && prof.avatarUrl.startsWith('http')
        ? prof.avatarUrl
        : account.avatarUrl;
    const updatedFollowers =
      Number(prof.followers ?? account.followers) || 0;
    const updatedFollowing =
      Number(prof.following ?? account.following) || 0;
    const updatedPosts =
      Number(prof.postsCount ?? account.postsCount) || 0;
    const updatedEncryptedSession =
      data.encryptedSession || account.encryptedSession;
    const nowIso = new Date().toISOString();

    if (currentUser) {
      try {
        await updateDoc(doc(db, 'accounts', account.id), {
          username: updatedUsername,
          fullName: updatedFullName,
          avatarUrl: updatedAvatar,
          followers: updatedFollowers,
          following: updatedFollowing,
          postsCount: updatedPosts,
          encryptedSession: updatedEncryptedSession,
          lastSyncAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                username: updatedUsername,
                fullName: updatedFullName,
                avatarUrl: updatedAvatar,
                followers: updatedFollowers,
                following: updatedFollowing,
                postsCount: updatedPosts,
                encryptedSession: updatedEncryptedSession,
                lastSyncAt: nowIso,
              }
            : a
        )
      );
    }

    await appendLog({
      accountId: account.id,
      accountUsername: updatedUsername,
      category: 'meta_oauth',
      severity: 'success',
      message:
        data.message ||
        `Synced profile with Meta Graph API for @${updatedUsername}.`,
      metadata: `Followers: ${updatedFollowers} · Posts: ${updatedPosts}`,
    });
  };

  // Update Account Details (Handle, Name, Avatar, Stats)
  const handleUpdateOfficialAccount = async (
    account: InstagramAccount,
    fields: {
      username: string;
      fullName: string;
      avatarUrl?: string;
      followers?: number;
      following?: number;
      postsCount?: number;
    }
  ) => {
    const cleanUsername = fields.username
      .trim()
      .replace(/^@/, '')
      .toLowerCase();
    const resp = await fetch('/api/meta/account/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountId: account.id,
        encryptedSession: account.encryptedSession,
        username: cleanUsername,
        fullName: fields.fullName,
        avatarUrl: fields.avatarUrl,
        followers: fields.followers,
        following: fields.following,
        postsCount: fields.postsCount,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to update account details');
    }

    const updatedUsername = data.username || cleanUsername;
    const updatedFullName =
      data.fullName || fields.fullName || `@${updatedUsername}`;
    const updatedAvatar =
      fields.avatarUrl && fields.avatarUrl.trim().startsWith('http')
        ? fields.avatarUrl.trim()
        : account.avatarUrl;
    const updatedFollowers =
      fields.followers !== undefined
        ? Number(fields.followers)
        : account.followers;
    const updatedFollowing =
      fields.following !== undefined
        ? Number(fields.following)
        : account.following;
    const updatedPosts =
      fields.postsCount !== undefined
        ? Number(fields.postsCount)
        : account.postsCount;
    const updatedEncryptedSession =
      data.encryptedSession || account.encryptedSession;
    const nowIso = new Date().toISOString();

    if (currentUser) {
      try {
        await updateDoc(doc(db, 'accounts', account.id), {
          username: updatedUsername,
          fullName: updatedFullName,
          avatarUrl: updatedAvatar,
          followers: updatedFollowers,
          following: updatedFollowing,
          postsCount: updatedPosts,
          encryptedSession: updatedEncryptedSession,
          lastSyncAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                username: updatedUsername,
                fullName: updatedFullName,
                avatarUrl: updatedAvatar,
                followers: updatedFollowers,
                following: updatedFollowing,
                postsCount: updatedPosts,
                encryptedSession: updatedEncryptedSession,
                lastSyncAt: nowIso,
              }
            : a
        )
      );
    }

    await appendLog({
      accountId: account.id,
      accountUsername: updatedUsername,
      category: 'session_vault',
      severity: 'info',
      message: `Updated account details for @${updatedUsername} (${updatedFullName}).`,
      metadata: `Followers: ${updatedFollowers} · Posts: ${updatedPosts}`,
    });
  };

  // Delete Account & Encrypted Token
  const handleDeleteAccount = async (account: InstagramAccount) => {
    if (currentUser) {
      try {
        await deleteDoc(doc(db, 'accounts', account.id));
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.DELETE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) => prev.filter((a) => a.id !== account.id));
    }
    setSelectedAccountIds((prev) => prev.filter((id) => id !== account.id));
    if (focusedVaultAccount?.id === account.id) {
      setFocusedVaultAccount(null);
    }

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'session_vault',
      severity: 'warning',
      message: `Removed account record and purged AES-256-GCM OAuth token for @${account.username}.`,
      metadata: 'OAuth Token Revoked',
    });
  };

  // Dispatch Individual or Bulk Operations into Account-Specific Task Queues
  const handleDispatchOperation = async (
    accountIds: string[],
    operationType: TaskOperationType,
    targetHandle: string
  ) => {
    const cleanTarget = (targetHandle || 'default_payload').slice(0, 256);

    for (const accId of accountIds) {
      const acc = accounts.find((a) => a.id === accId);
      if (!acc) continue;

      const taskId = `task_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      const isAuthorized = acc.status === 'authorized';

      const newTask: AccountTask = {
        id: taskId,
        ownerId: currentUser?.uid || 'local_preview',
        accountId: acc.id,
        accountUsername: acc.username,
        operationType,
        targetHandle: cleanTarget,
        status: isAuthorized ? 'queued' : 'failed',
        progress: 0,
        retryCount: 0,
        maxRetries: 3,
        errorMessage: isAuthorized
          ? ''
          : `Blocked: Account is in ${acc.status} state. Reconnect Official Meta OAuth before queuing tasks.`,
      };

      if (currentUser) {
        try {
          const { id: _unused, ...taskData } = newTask;
          await setDoc(doc(db, 'tasks', taskId), {
            ...taskData,
            ownerId: currentUser.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `tasks/${taskId}`);
        }
      } else {
        setTasks((prev) => [newTask, ...prev]);
      }

      await appendLog({
        accountId: acc.id,
        accountUsername: acc.username,
        category: 'task_queue',
        severity: isAuthorized ? 'info' : 'error',
        message: isAuthorized
          ? `Enqueued ${formatOperationLabel(
              operationType
            )} (${cleanTarget}) via Official Meta Graph API.`
          : `Rejected task ${formatOperationLabel(
              operationType
            )}: token requires reconnection.`,
        metadata: `Official Meta API · Max concurrency ${acc.concurrencyLimit}x`,
      });
    }
  };

  // Execute Official Meta Graph API Task Queue Tick
  const stepTaskQueueWorker = useCallback(async () => {
    const schedule = selectRunnableTasksForFleet(accounts, tasks);

    const runningTasks = tasks.filter(
      (t) =>
        t.status === 'running' && !executingTaskIdsRef.current.has(t.id)
    );

    for (const task of runningTasks) {
      const acc = accounts.find((a) => a.id === task.accountId);
      if (!acc) continue;

      executingTaskIdsRef.current.add(task.id);
      try {
        const resp = await fetch('/api/meta/execute-task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: acc.username,
            encryptedSession: acc.encryptedSession,
            operationType: task.operationType,
            targetHandle: task.targetHandle,
            concurrencyLimit: acc.concurrencyLimit,
          }),
        });
        const data = await resp.json();

        if (resp.ok) {
          if (currentUser) {
            try {
              await updateDoc(doc(db, 'tasks', task.id), {
                status: 'completed',
                progress: 100,
                retryCount: task.retryCount,
                errorMessage: '',
                updatedAt: serverTimestamp(),
              });
            } catch {
              // ignore
            }
          } else {
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id
                  ? {
                      ...t,
                      status: 'completed',
                      progress: 100,
                      errorMessage: '',
                    }
                  : t
              )
            );
          }

          const nextBudget = Math.max(0, acc.rateLimitRemaining - 1);
          const nowIso = new Date().toISOString();
          const prof = data.profile || {};
          const updatedUsername =
            prof.username && !prof.username.startsWith('ig_')
              ? prof.username
              : acc.username;
          const updatedFullName = (prof.fullName || acc.fullName).slice(
            0,
            120
          );
          const updatedAvatar =
            prof.avatarUrl &&
            typeof prof.avatarUrl === 'string' &&
            prof.avatarUrl.startsWith('http')
              ? prof.avatarUrl.slice(0, 2000)
              : acc.avatarUrl;
          const updatedFollowers =
            Number(prof.followers ?? acc.followers) || 0;
          const updatedFollowing =
            Number(prof.following ?? acc.following) || 0;
          const updatedPosts =
            Number(prof.postsCount ?? acc.postsCount) || 0;
          const refreshedSession =
            data.encryptedSession || acc.encryptedSession;
          const refreshedValidUntil =
            data.sessionValidUntil || acc.sessionValidUntil;

          if (currentUser) {
            try {
              await updateDoc(doc(db, 'accounts', acc.id), {
                username: updatedUsername,
                fullName: updatedFullName,
                avatarUrl: updatedAvatar,
                followers: updatedFollowers,
                following: updatedFollowing,
                postsCount: updatedPosts,
                status: 'authorized',
                encryptedSession: refreshedSession,
                sessionValidUntil: refreshedValidUntil,
                rateLimitRemaining: nextBudget,
                lastSyncAt: nowIso,
                updatedAt: serverTimestamp(),
              });
            } catch {
              // ignore
            }
          } else {
            setAccounts((prev) =>
              prev.map((a) =>
                a.id === acc.id
                  ? {
                      ...a,
                      username: updatedUsername,
                      fullName: updatedFullName,
                      avatarUrl: updatedAvatar,
                      followers: updatedFollowers,
                      following: updatedFollowing,
                      postsCount: updatedPosts,
                      encryptedSession: refreshedSession,
                      sessionValidUntil: refreshedValidUntil,
                      rateLimitRemaining: nextBudget,
                      lastSyncAt: nowIso,
                    }
                  : a
              )
            );
          }

          await appendLog({
            accountId: acc.id,
            accountUsername: acc.username,
            category: 'task_queue',
            severity: 'success',
            message:
              data.message ||
              `Completed ${formatOperationLabel(task.operationType)}.`,
            metadata: `Official Meta Graph API · Semaphore(${acc.concurrencyLimit}) · Budget ${nextBudget}/200`,
          });
        } else {
          const errText = (
            data.error || 'Task failed in Official Meta Graph API worker'
          ).slice(0, 512);
          if (currentUser) {
            try {
              await updateDoc(doc(db, 'tasks', task.id), {
                status: 'failed',
                progress: task.progress,
                retryCount: task.retryCount,
                errorMessage: errText,
                updatedAt: serverTimestamp(),
              });
            } catch {
              // ignore
            }
          } else {
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id
                  ? { ...t, status: 'failed', errorMessage: errText }
                  : t
              )
            );
          }

          if (data.accountStatus) {
            const newAccStatus = data.accountStatus as AccountStatus;
            const nowIso = new Date().toISOString();
            if (currentUser) {
              try {
                await updateDoc(doc(db, 'accounts', acc.id), {
                  status: newAccStatus,
                  lastSyncAt: nowIso,
                  updatedAt: serverTimestamp(),
                });
              } catch {
                // ignore
              }
            } else {
              setAccounts((prev) =>
                prev.map((a) =>
                  a.id === acc.id
                    ? { ...a, status: newAccStatus, lastSyncAt: nowIso }
                    : a
                )
              );
            }
          }

          await appendLog({
            accountId: acc.id,
            accountUsername: acc.username,
            category: 'task_queue',
            severity: 'error',
            message: errText,
            metadata: formatOperationLabel(task.operationType),
          });
        }
      } finally {
        executingTaskIdsRef.current.delete(task.id);
      }
    }

    for (const runnableId of schedule.runnableTaskIds) {
      const task = tasks.find((t) => t.id === runnableId);
      if (!task) continue;

      if (currentUser) {
        try {
          await updateDoc(doc(db, 'tasks', task.id), {
            status: 'running',
            progress: 35,
            retryCount: task.retryCount,
            errorMessage: '',
            updatedAt: serverTimestamp(),
          });
        } catch {
          // ignore
        }
      } else {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === task.id
              ? { ...t, status: 'running', progress: 35, errorMessage: '' }
              : t
          )
        );
      }
    }
  }, [accounts, tasks, currentUser, appendLog]);

  // Background Async Worker Loop
  useEffect(() => {
    if (!isWorkerActive) return;
    const hasPending = tasks.some(
      (t) => t.status === 'queued' || t.status === 'running'
    );
    if (!hasPending) return;

    const timer = setInterval(() => {
      stepTaskQueueWorker();
    }, 1800);
    return () => clearInterval(timer);
  }, [isWorkerActive, tasks, stepTaskQueueWorker]);

  // Token Vault Handlers
  const handleValidateSession = async (account: InstagramAccount) => {
    const resp = await fetch('/api/meta/session/validate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        encryptedSession: account.encryptedSession,
        username: account.username,
        liveCheck: false,
      }),
    });
    const data = await resp.json();

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'session_vault',
      severity: data.valid ? 'success' : 'error',
      message: data.valid
        ? `Verified AES-256-GCM OAuth token tag and identity (${data.androidDeviceId}).`
        : `Token integrity check failed for @${account.username}: ${data.error}`,
      metadata: data.valid ? `IG ID=${data.dsUserId}` : 'Invalid GCM AuthTag',
    });

    return data;
  };

  const handleImportSessionJson = async (
    account: InstagramAccount,
    rawJson: string
  ) => {
    const resp = await fetch('/api/meta/session/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rawSessionJson: rawJson,
        username: account.username,
        liveVerify: true,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to import token JSON');
    }

    const nowIso = new Date().toISOString();
    const updatedFullName = (data.fullName || account.fullName).slice(0, 120);
    const updatedAvatar =
      data.avatarUrl &&
      typeof data.avatarUrl === 'string' &&
      data.avatarUrl.startsWith('http')
        ? data.avatarUrl.slice(0, 2000)
        : account.avatarUrl;
    const updatedFollowers =
      Number(data.followers ?? account.followers) || 0;
    const updatedFollowing =
      Number(data.following ?? account.following) || 0;
    const updatedPosts = Number(data.postsCount ?? account.postsCount) || 0;

    if (currentUser) {
      try {
        await updateDoc(doc(db, 'accounts', account.id), {
          status: 'authorized',
          fullName: updatedFullName,
          avatarUrl: updatedAvatar,
          followers: updatedFollowers,
          following: updatedFollowing,
          postsCount: updatedPosts,
          encryptedSession: data.encryptedSession,
          sessionValidUntil: data.sessionValidUntil,
          rateLimitRemaining: account.rateLimitRemaining,
          lastSyncAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                status: 'authorized',
                fullName: updatedFullName,
                avatarUrl: updatedAvatar,
                followers: updatedFollowers,
                following: updatedFollowing,
                postsCount: updatedPosts,
                encryptedSession: data.encryptedSession,
                sessionValidUntil: data.sessionValidUntil,
                lastSyncAt: nowIso,
              }
            : a
        )
      );
    }

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'session_vault',
      severity: 'success',
      message: `Imported Official Meta OAuth token payload and sealed with AES-256-GCM.`,
      metadata: `IG ID=${data.dsUserId}`,
    });
  };

  const handleExportSessionJson = async (
    account: InstagramAccount
  ): Promise<string> => {
    const resp = await fetch('/api/meta/session/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ encryptedSession: account.encryptedSession }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to export token');
    }

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'session_vault',
      severity: 'info',
      message: `Exported decrypted Official Meta OAuth token JSON for @${account.username}.`,
      metadata: `Exported at ${data.exportedAt}`,
    });

    return JSON.stringify(data.settings, null, 2);
  };

  const handlePurgeSession = async (account: InstagramAccount) => {
    const expiredIso = new Date(Date.now() - 60000).toISOString();
    const nowIso = new Date().toISOString();

    if (currentUser) {
      try {
        await updateDoc(doc(db, 'accounts', account.id), {
          status: 'session_expired',
          encryptedSession: account.encryptedSession,
          sessionValidUntil: expiredIso,
          rateLimitRemaining: account.rateLimitRemaining,
          lastSyncAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `accounts/${account.id}`
        );
      }
    } else {
      setAccounts((prev) =>
        prev.map((a) =>
          a.id === account.id
            ? {
                ...a,
                status: 'session_expired',
                sessionValidUntil: expiredIso,
                lastSyncAt: nowIso,
              }
            : a
        )
      );
    }

    await appendLog({
      accountId: account.id,
      accountUsername: account.username,
      category: 'session_vault',
      severity: 'warning',
      message: `Marked Official Meta OAuth token expired for @${account.username}. Re-authorization required before task execution.`,
      metadata: 'OAuth Token Invalidated',
    });
  };

  const handleRetryFailedTask = async (task: AccountTask) => {
    if (currentUser) {
      try {
        await updateDoc(doc(db, 'tasks', task.id), {
          status: 'queued',
          progress: 0,
          retryCount: Math.min(10, task.retryCount + 1),
          errorMessage: '',
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `tasks/${task.id}`);
      }
    } else {
      setTasks((prev) =>
        prev.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: 'queued',
                progress: 0,
                retryCount: Math.min(10, t.retryCount + 1),
                errorMessage: '',
              }
            : t
        )
      );
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    if (currentUser) {
      try {
        await deleteDoc(doc(db, 'tasks', taskId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `tasks/${taskId}`);
      }
    } else {
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    }
  };

  const handleClearLogs = async () => {
    if (currentUser) {
      for (const l of logs) {
        try {
          await deleteDoc(doc(db, 'logs', l.id));
        } catch {
          // ignore
        }
      }
    } else {
      setLogs([]);
    }
  };

  // Summary KPIs
  const authorizedCount = accounts.filter(
    (a) => a.status === 'authorized'
  ).length;
  const expiredCount = accounts.filter(
    (a) => a.status === 'session_expired'
  ).length;
  const totalFollowers = accounts.reduce((sum, a) => sum + a.followers, 0);
  const activeTaskCount = tasks.filter(
    (t) => t.status === 'running' || t.status === 'queued'
  ).length;

  const activeWorkspaceAccount =
    accounts.find((a) => a.id === activeWorkspaceAccountId) ||
    accounts[0] ||
    null;

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex">
        {/* Dark Slate Sidebar Navigation */}
        <SidebarNav
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          accountsCount={accounts.length}
          activeTaskCount={activeTaskCount}
          userEmail={currentUser?.email}
        />

        {/* Light Workspace Shell */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Top Contextual Bar */}
          <header className="h-14 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-4 sticky top-0 z-20">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                aria-label="Open navigation sidebar"
                onClick={() => setMobileSidebarOpen(true)}
                className="lg:hidden p-1.5 text-slate-600 hover:text-slate-900 rounded-lg border border-slate-200"
              >
                <Menu className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-2 text-xs min-w-0">
                <span className="text-slate-400 font-medium hidden sm:inline">
                  Workspace
                </span>
                <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                  /
                </span>
                <span className="font-semibold text-slate-900 truncate">
                  {DASHBOARD_SECTION_TITLES[activeSection]}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {accounts.length > 0 && (
                <select
                  aria-label="Active workspace account"
                  value={activeWorkspaceAccount?.id || ''}
                  onChange={(e) => setActiveWorkspaceAccountId(e.target.value)}
                  className="hidden sm:block max-w-[220px] px-3 py-1.5 text-xs font-medium bg-[#F8FAFC] border border-slate-200 rounded-lg text-slate-900 truncate"
                >
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      @{acc.username} · {acc.oauthFlow === 'facebook_login' ? 'FB' : 'IG'}
                    </option>
                  ))}
                </select>
              )}

              {isOAuthLaunching && (
                <span className="text-xs text-blue-700 font-medium whitespace-nowrap">
                  Authorizing...
                </span>
              )}

              {currentUser ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-[#F8FAFC] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Cloud Vault Sign In
                </button>
              )}
            </div>
          </header>

          {/* Main Content Area */}
          <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 py-7 space-y-6">
            {authBannerError && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-800 flex items-center justify-between gap-4">
                <span>{authBannerError}</span>
                <button
                  type="button"
                  onClick={() => setAuthBannerError('')}
                  className="text-amber-900 font-semibold underline shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Overview Header + KPI Strip on Accounts View */}
            {activeSection === 'accounts' && (
              <section className="space-y-6">
                <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
                  <div>
                    <div className="text-xs text-slate-500 font-medium">
                      <span>Official Meta Graph API v22.0</span>
                      <span aria-hidden="true"> · </span>
                      <span>Instagram Login & Facebook Login OAuth 2.0</span>
                      <span aria-hidden="true"> · </span>
                      <span>
                        {currentUser
                          ? `Synced (${currentUser.email})`
                          : 'AES-256-GCM Encrypted Vault'}
                      </span>
                    </div>
                    <h1 className="text-2xl font-bold tracking-tight text-slate-900 font-display mt-1">
                      Instagram Accounts & Automation Hub
                    </h1>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveSection('oauth_setup')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      OAuth & Webhooks Setup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const authorizedIds = accounts
                          .filter((a) => a.status === 'authorized')
                          .map((a) => a.id);
                        handleDispatchOperation(
                          authorizedIds,
                          'validate_session',
                          'bulk_oauth_token_verify'
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Verify Tokens ({authorizedCount})
                    </button>
                  </div>
                </div>

                {/* 4-Column KPI Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-5">
                    <div className="text-xs font-medium text-slate-500">
                      Connected Accounts
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {authorizedCount} / {accounts.length}
                      </span>
                      <span className="text-xs text-emerald-700 font-medium">
                        OAuth Active
                      </span>
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500">
                      Instagram Login & Facebook Page discovery
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5">
                    <div className="text-xs font-medium text-slate-500">
                      Combined Audience
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {totalFollowers.toLocaleString()}
                      </span>
                      <span className="text-xs text-slate-600 font-mono tabular-nums">
                        {accounts.reduce((s, a) => s + a.postsCount, 0).toLocaleString()} posts
                      </span>
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500">
                      Graph API follower & media totals
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5">
                    <div className="text-xs font-medium text-slate-500">
                      Token Health
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {expiredCount}
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          expiredCount > 0 ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {expiredCount > 0 ? 'Refresh Needed' : 'All Valid'}
                      </span>
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500">
                      60-day OAuth token lifecycle
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5">
                    <div className="text-xs font-medium text-slate-500">
                      Queued API Operations
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                        {activeTaskCount}
                      </span>
                      <span className="text-xs text-blue-600 font-mono tabular-nums">
                        {tasks.filter((t) => t.status === 'completed').length} completed
                      </span>
                    </div>
                    <div className="mt-2 text-[11px] text-slate-500">
                      Publishing, comments, DMs & insights
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Active Workspace Section */}
            {activeSection === 'accounts' && (
              <AccountFleetPanel
                accounts={accounts}
                selectedIds={selectedAccountIds}
                onToggleSelect={(id) =>
                  setSelectedAccountIds((prev) =>
                    prev.includes(id)
                      ? prev.filter((item) => item !== id)
                      : [...prev, id]
                  )
                }
                onSelectAll={setSelectedAccountIds}
                onConnectWithOAuth={handleConnectWithOAuth}
                onConnectWithOfficialToken={handleConnectWithOfficialToken}
                onRefreshOfficialToken={handleRefreshOfficialToken}
                onNavigateSection={(sec, acc) => {
                  if (acc) setActiveWorkspaceAccountId(acc.id);
                  setActiveSection(sec);
                }}
                onInspectSession={(acc) => {
                  setFocusedVaultAccount(acc);
                  setActiveSection('vault');
                }}
                onDispatchOperation={async (ids, op, target) => {
                  await handleDispatchOperation(ids, op, target);
                  setActiveSection('queue');
                }}
                onSyncProfile={handleSyncOfficialProfile}
                onUpdateAccount={handleUpdateOfficialAccount}
                onDeleteAccount={handleDeleteAccount}
              />
            )}

            {activeSection === 'publishing' && (
              <PublishingPanel
                activeAccount={activeWorkspaceAccount}
                ownerUid={currentUser?.uid || null}
                onLogEvent={appendLog}
                onConnectOAuth={() => handleConnectWithOAuth('instagram_login')}
                onOpenCommentsForMedia={(mediaId) => {
                  setInboxMediaId(mediaId);
                  setActiveSection('inbox');
                }}
              />
            )}

            {activeSection === 'automation' && (
              <AutomationPanel
                activeAccount={activeWorkspaceAccount}
                allAccounts={accounts}
                onLogEvent={appendLog}
              />
            )}

            {activeSection === 'inbox' && (
              <InboxInsightsPanel
                activeAccount={activeWorkspaceAccount}
                initialMediaId={inboxMediaId}
                onLogEvent={appendLog}
                onConnectOAuth={() => handleConnectWithOAuth('instagram_login')}
              />
            )}

            {activeSection === 'oauth_setup' && (
              <MetaOAuthSetupPanel
                onConnectWithOAuth={handleConnectWithOAuth}
                onConnectWithOfficialToken={handleConnectWithOfficialToken}
              />
            )}

            {activeSection === 'vault' && (
              <SessionVaultPanel
                accounts={accounts}
                focusedAccount={focusedVaultAccount}
                onSelectAccount={setFocusedVaultAccount}
                onValidateSession={handleValidateSession}
                onRefreshOfficialToken={handleRefreshOfficialToken}
                onReconnectOfficialOAuth={handleConnectWithOAuth}
                onImportSessionJson={handleImportSessionJson}
                onExportSessionJson={handleExportSessionJson}
                onPurgeSession={handlePurgeSession}
              />
            )}

            {activeSection === 'queue' && (
              <TaskQueuePanel
                accounts={accounts}
                tasks={tasks}
                isWorkerActive={isWorkerActive}
                onToggleWorker={() => setIsWorkerActive((v) => !v)}
                onEnqueueTask={handleDispatchOperation}
                onStepWorkerNow={stepTaskQueueWorker}
                onRetryFailedTask={handleRetryFailedTask}
                onDeleteTask={handleDeleteTask}
              />
            )}

            {activeSection === 'logs' && (
              <ActivityLogPanel logs={logs} onClearLogs={handleClearLogs} />
            )}

            {activeSection === 'architecture' && <PythonArchitecturePanel />}
          </main>

          {/* Quiet Minimal Footer */}
          <footer className="bg-white border-t border-slate-200 px-6 py-4 mt-auto">
            <div className="max-w-[1360px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
              <span>InstaPulse — Official Meta Instagram Graph API Workspace</span>
              <span>Instagram Login & Facebook Login OAuth 2.0</span>
            </div>
          </footer>
        </div>
      </div>
    </ErrorBoundary>
  );
}
