import React from 'react';
import { Bot, ExternalLink, X } from 'lucide-react';
import { claudeInstallUrl } from '../services/mcpConnections';

/** Shown in the app until the person has connected an AI assistant. */
export const ConnectBanner: React.FC<{ serverUrl: string; onHide: () => void }> = ({
  serverUrl,
  onHide,
}) => (
  <section
    aria-labelledby="connect-banner-title"
    className="relative mb-6 flex flex-col gap-4 rounded-3xl bg-[#1f6f54] p-5 pr-14 text-white shadow-lg ring-4 ring-emerald-200 sm:flex-row sm:items-center sm:pr-16"
  >
    <div className="flex flex-1 items-start gap-4">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/15">
        <Bot className="h-6 w-6" aria-hidden="true" />
      </div>
      <div>
        <h2 id="connect-banner-title" className="text-base font-bold">
          Connect your AI to Family Hub
        </h2>
        <p className="mt-0.5 text-sm text-emerald-50">
          Then just ask it to plan a shopping list, add a recipe or split trip costs.
        </p>
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <a
        href={claudeInstallUrl(serverUrl)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-white px-5 text-sm font-bold text-[#1f6f54] transition hover:bg-emerald-50"
      >
        Connect Claude
        <ExternalLink className="h-4 w-4" aria-hidden="true" />
      </a>
      <a
        href="/connect"
        className="inline-flex min-h-[44px] items-center text-sm font-semibold underline underline-offset-2"
      >
        Codex or Antigravity
      </a>
    </div>
    <button
      type="button"
      onClick={onHide}
      aria-label="Hide this message"
      className="absolute top-2 right-2 flex h-11 w-11 items-center justify-center rounded-xl text-emerald-50 transition hover:bg-white/15"
    >
      <X className="h-4 w-4" />
    </button>
  </section>
);
