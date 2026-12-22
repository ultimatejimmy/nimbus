import React from 'react';
import { Shield } from 'lucide-react';
import { CloudProviderId } from '../../cloud/types';

// Keep in step with oauth.ts: only providers with a relay URL pass tokens through it.
const SIGN_IN: Record<CloudProviderId, string | null> = {
  none: null,
  gdrive:
    'Google Drive access is limited to files Nimbus creates or opens. A small Nimbus relay is used only to sign you in and renew that sign-in. It stores nothing, and your books and reading data never pass through it.',
  dropbox:
    'A small Nimbus relay is used only to sign you in to Dropbox and renew that sign-in. At sign-in it holds your tokens for up to five minutes until Nimbus collects them, then deletes them. Your books and reading data never pass through it.',
  onedrive: 'You sign in directly with Microsoft.',
  webdav:
    'Your password is sent to your own server. If you set a CORS proxy, your requests, password and files pass through it, so use one you trust.',
};

export const PrivacyNote: React.FC<{ provider: CloudProviderId }> = ({ provider }) => (
  <div className="flex gap-2.5 text-xs text-slate-500 dark:text-slate-400">
    <Shield className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
    <div className="space-y-1">
      <p className="font-medium text-slate-700 dark:text-slate-300">Your library stays yours</p>
      <p>
        Nimbus has no account of its own and no analytics. Your sign-in is saved in this browser, and your books and
        reading data go between this browser and your own cloud storage.
      </p>
      <p>
        Looking up a word while reading sends that word to Wiktionary. The Translate and Wikipedia buttons open those
        sites with it.
      </p>
      <p>
        Finding a cover or details sends the book's title, author or ISBN to Open Library, and to Apple Books and
        Amazon if you turn them on.
      </p>
      {SIGN_IN[provider] && <p>{SIGN_IN[provider]}</p>}
    </div>
  </div>
);
