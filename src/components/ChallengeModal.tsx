import React, { useState } from 'react';
import { KeyRound, ShieldCheck, X } from 'lucide-react';
import { InstagramAccount } from '../types';

interface ChallengeModalProps {
  account: InstagramAccount | null;
  onClose: () => void;
  onResolveChallenge: (
    account: InstagramAccount,
    code: string,
    password?: string
  ) => Promise<void>;
}

export const ChallengeModal: React.FC<ChallengeModalProps> = ({
  account,
  onClose,
  onResolveChallenge,
}) => {
  const [otpCode, setOtpCode] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!account) return null;

  const is2FA = account.status === 'two_factor_required';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    const cleanCode = otpCode.replace(/\s+/g, '');
    if (!/^\d{6,8}$/.test(cleanCode)) {
      setErrorMsg('Enter a valid 6-digit verification code (or 8-digit backup code).');
      return;
    }
    setIsSubmitting(true);
    try {
      await onResolveChallenge(account, cleanCode, password.trim() || undefined);
      setOtpCode('');
      setPassword('');
      onClose();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="challenge-dialog-title"
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h3 id="challenge-dialog-title" className="text-sm font-semibold text-slate-900">
                {is2FA
                  ? 'Two-Factor Authentication (TOTP / SMS)'
                  : 'Instagram Checkpoint Challenge Resolution'}
              </h3>
              <p className="text-xs text-slate-500">
                Account: <span className="font-semibold text-slate-800">@{account.username}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close verification dialog"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            {is2FA
              ? 'aiograpi raised TwoFactorRequired during session handshake. Submit the 6-digit authenticator / SMS code (or 8-digit backup code) to complete verification and persist the encrypted session.'
              : 'Instagram requested checkpoint verification or session renewal. Submit the 6-digit security code sent to the account recovery endpoint.'}
          </p>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          <div>
            <label htmlFor="challenge-otp-input" className="block text-xs font-medium text-slate-700 mb-1.5">
              Verification Code (6-Digit OTP or 8-Digit Backup Code)
            </label>
            <input
              id="challenge-otp-input"
              type="text"
              maxLength={9}
              required
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm font-mono tracking-widest bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label htmlFor="challenge-password-input" className="block text-xs font-medium text-slate-700 mb-1.5">
              Account Password (Optional if session cached in worker)
            </label>
            <input
              id="challenge-password-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Leave blank if just prompted during login"
              className="w-full px-3.5 py-2 text-xs bg-[#F9FAFB] border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {isSubmitting ? 'Verifying with aiograpi...' : 'Verify & Restore Session'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
