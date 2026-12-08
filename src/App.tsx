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
  TaskOperationType,
} from './types';
import {
  buildAccountAvatarDataUri,
  formatOperationLabel,
  selectRunnableTasksForFleet,
} from './utils/accountEngine';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AccountFleetPanel } from './components/AccountFleetPanel';
import { MetaApiStudioPanel } from './components/MetaApiStudioPanel';
import { SessionVaultPanel } from './components/SessionVaultPanel';
import { TaskQueuePanel } from './components/TaskQueuePanel';
import { ActivityLogPanel } from './components/ActivityLogPanel';
import { PythonArchitecturePanel } from './components/PythonArchitecturePanel';

type ActiveTab =
  | 'fleet'
  | 'meta_studio'
  | 'vault'
  | 'queue'
  | 'logs'
  | 'architecture';

export default function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('fleet');
  const [metaStudioSection, setMetaStudioSection] = useState<
    'config' | 'media_publish' | 'comments_dms' | 'automation_webhooks'
  >('config');

  const [accounts, setAccounts] = useState<InstagramAccount[]>([]);
  const [tasks, setTasks] = useState<AccountTask[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [focusedVaultAccount, setFocusedVaultAccount] =
    useState<InstagramAccount | null>(null);
  const [isWorkerActive, setIsWorkerActive] = useState(true);
  const [authBannerError, setAuthBannerError] = useState('');
  const executingTaskIdsRef = useRef<Set<string>>(new Set());

  // Track Firebase Auth state
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user);
      setAuthReady(true);
    });
    return () => unsubscribe();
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

  // Persist an Official Meta API Account (from OAuth popup callback or Tester Token)
  const saveOfficialMetaAccount = useCallback(
    async (data: {
      username?: string;
      fullName?: string;
      avatarUrl?: string;
      followers?: number;
      following?: number;
      postsCount?: number;
      status?: string;
      igUserId?: string;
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
        (a) => a.username.toLowerCase() === resolvedUsername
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
        igUserId: String(data.igUserId || '').slice(0, 128),
        accountType: String(data.accountType || 'BUSINESS').slice(0, 64),
        grantedScopes: String(data.grantedScopes || '').slice(0, 1024),
        proxyUrl: '',
        deviceModel: String(
          data.deviceModel || 'Official Meta Graph API'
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

      await appendLog({
        accountId,
        accountUsername: newAccount.username,
        category: 'meta_oauth',
        severity: 'success',
        message: `Connected Official Meta API account @${newAccount.username} (${newAccount.accountType}) and sealed 60-day long-lived OAuth token with AES-256-GCM.`,
        metadata: `IG ID ${newAccount.igUserId} · Scopes: ${
          (newAccount.grantedScopes || '').split(',').filter(Boolean).length
        }`,
      });
    },
    [accounts, currentUser, appendLog]
  );

  // Listen for Official Instagram OAuth 2.0 Popup postMessage events
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== 'object') return;
      if (
        event.data.type === 'INSTAGRAM_OAUTH_SUCCESS' &&
        event.data.account
      ) {
        setAuthBannerError('');
        saveOfficialMetaAccount(event.data.account);
      } else if (event.data.type === 'INSTAGRAM_OAUTH_ERROR') {
        setAuthBannerError(
          String(
            event.data.error ||
              'Official Instagram OAuth authorization failed.'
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

  // Launch Official Instagram OAuth 2.0 Popup Flow
  const handleConnectWithInstagramOAuth = async () => {
    setAuthBannerError('');
    const redirectUri = `${window.location.origin}/auth/instagram/callback`;
    const resp = await fetch(
      `/api/meta/oauth/url?redirect_uri=${encodeURIComponent(redirectUri)}`
    );
    const data = await resp.json();
    if (!resp.ok || !data.url) {
      setMetaStudioSection('config');
      setActiveTab('meta_studio');
      const errMsg =
        data.error ||
        'Configure your Instagram App ID & App Secret in Meta API Configuration before launching OAuth, or connect directly with a Development Mode Tester Access Token.';
      setAuthBannerError(errMsg);
      throw new Error(errMsg);
    }

    window.open(
      data.url,
      'instagram_oauth_popup',
      'width=620,height=740,menubar=no,toolbar=no,location=yes,status=yes'
    );
  };

  // Connect Official Meta Account via Development Mode / Tester Access Token
  const handleConnectWithOfficialToken = async (params: {
    accessToken: string;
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
    await saveOfficialMetaAccount(data);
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
        `Refreshed Official Meta long-lived OAuth token for @${
          account.username
        } (valid until ${data.sessionValidUntil.slice(0, 10)}).`,
      metadata: 'ig_refresh_token · 60d TTL',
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

  // Update & Save Account Details (Handle, Name, Avatar, Follower stats)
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

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#F9FAFB] text-slate-900 flex flex-col">
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-8 sticky top-0 z-30">
          {/* Zone 1: Single text element Brand wordmark */}
          <a
            href="#fleet"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('fleet');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 font-display whitespace-nowrap shrink-0"
          >
            InstaPulse
          </a>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav
            aria-label="Primary Navigation"
            className="flex items-center gap-6 text-sm font-medium text-slate-600 overflow-x-auto"
          >
            {(
              [
                ['fleet', 'Account Fleet'],
                ['meta_studio', 'Meta API & Studio'],
                ['vault', 'OAuth Token Vault'],
                ['queue', 'Task Queues'],
                ['logs', 'Activity Logs'],
                ['architecture', 'FastAPI & MySQL'],
              ] as const
            ).map(([tabKey, label]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setActiveTab(tabKey)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === tabKey
                    ? 'text-slate-900 border-blue-600 font-semibold'
                    : 'text-slate-600 border-transparent hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center gap-3 shrink-0">
            {currentUser ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-[#F9FAFB] border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={handleGoogleSignIn}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                Cloud Vault Sign In
              </button>
            )}
          </div>
        </header>

        {/* Main Workspace Container */}
        <main className="flex-1 max-w-[1360px] w-full mx-auto px-6 py-8 space-y-8">
          {authBannerError && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-800 flex items-center justify-between">
              <span>{authBannerError}</span>
              <button
                type="button"
                onClick={() => setAuthBannerError('')}
                className="text-amber-900 font-medium underline ml-4"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Contextual Header & KPI Strip */}
          <section className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-xs text-slate-500 font-medium">
                  <span>Official Meta Instagram Graph API v22.0</span>
                  <span aria-hidden="true"> · </span>
                  <span>Direct Instagram Login OAuth 2.0</span>
                  <span aria-hidden="true"> · </span>
                  <span>
                    {currentUser
                      ? `Cloud Vault Synced (${currentUser.email})`
                      : 'AES-256-GCM Encrypted OAuth Token Vault'}
                  </span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 font-display mt-1">
                  Official Meta Instagram Account Fleet & Automation
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setMetaStudioSection('config');
                    setActiveTab('meta_studio');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Meta API Configuration & Studio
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
                  Verify All OAuth Tokens ({authorizedCount})
                </button>
              </div>
            </div>

            {/* 4-Column Flat iOS Metric Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="text-xs font-medium text-slate-500">
                  Authorized Official Meta Accounts
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                    {authorizedCount} / {accounts.length}
                  </span>
                  <span className="text-xs text-emerald-700 font-medium">
                    OAuth 2.0 Active
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  Direct Instagram Login & 60-day long-lived tokens
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="text-xs font-medium text-slate-500">
                  Combined Fleet Audience
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                    {totalFollowers.toLocaleString()}
                  </span>
                  <span className="text-xs text-slate-600 font-mono tabular-nums">
                    {accounts.reduce((s, a) => s + a.postsCount, 0)} posts
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  Real-time Graph API follower & media telemetry
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="text-xs font-medium text-slate-500">
                  OAuth Token Health & Expiry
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
                    {expiredCount > 0 ? 'Refresh Needed' : 'All Tokens Valid'}
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  60-day `ig_refresh_token` auto-renewal support
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="text-xs font-medium text-slate-500">
                  Active Graph API Queue Tasks
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
                    {activeTaskCount}
                  </span>
                  <span className="text-xs text-blue-600 font-mono tabular-nums">
                    {tasks.filter((t) => t.status === 'completed').length}{' '}
                    completed
                  </span>
                </div>
                <div className="mt-2 text-[11px] text-slate-500">
                  Official publishing, comments, DMs & insights
                </div>
              </div>
            </div>
          </section>

          {/* Active Workspace Tab View */}
          {activeTab === 'fleet' && (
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
              onConnectWithInstagramOAuth={handleConnectWithInstagramOAuth}
              onConnectWithOfficialToken={handleConnectWithOfficialToken}
              onRefreshOfficialToken={handleRefreshOfficialToken}
              onOpenMetaStudio={(section) => {
                if (section) setMetaStudioSection(section);
                setActiveTab('meta_studio');
              }}
              onInspectSession={(acc) => {
                setFocusedVaultAccount(acc);
                setActiveTab('vault');
              }}
              onDispatchOperation={async (ids, op, target) => {
                await handleDispatchOperation(ids, op, target);
                setActiveTab('queue');
              }}
              onSyncProfile={handleSyncOfficialProfile}
              onUpdateAccount={handleUpdateOfficialAccount}
              onDeleteAccount={handleDeleteAccount}
            />
          )}

          {activeTab === 'meta_studio' && (
            <MetaApiStudioPanel
              accounts={accounts}
              onConnectWithInstagramOAuth={handleConnectWithInstagramOAuth}
              onConnectWithOfficialToken={handleConnectWithOfficialToken}
              onLogEvent={appendLog}
              initialSection={metaStudioSection}
            />
          )}

          {activeTab === 'vault' && (
            <SessionVaultPanel
              accounts={accounts}
              focusedAccount={focusedVaultAccount}
              onSelectAccount={setFocusedVaultAccount}
              onValidateSession={handleValidateSession}
              onRefreshOfficialToken={handleRefreshOfficialToken}
              onReconnectOfficialOAuth={handleConnectWithInstagramOAuth}
              onImportSessionJson={handleImportSessionJson}
              onExportSessionJson={handleExportSessionJson}
              onPurgeSession={handlePurgeSession}
            />
          )}

          {activeTab === 'queue' && (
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

          {activeTab === 'logs' && (
            <ActivityLogPanel logs={logs} onClearLogs={handleClearLogs} />
          )}

          {activeTab === 'architecture' && <PythonArchitecturePanel />}
        </main>

        {/* Quiet Minimal Footer */}
        <footer className="bg-white border-t border-slate-200 px-6 py-4 mt-12">
          <div className="max-w-[1360px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
            <span>
              InstaPulse — Official Meta Instagram Graph API & OAuth 2.0 Fleet
              Manager
            </span>
            <span>
              Compliant with Meta Graph API permissions, 24h messaging windows,
              and platform rate limits
            </span>
          </div>
        </footer>
      </div>
    </ErrorBoundary>
  );
}
