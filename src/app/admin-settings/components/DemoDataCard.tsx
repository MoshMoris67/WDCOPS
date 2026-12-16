'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { toast } from '@/lib/toast';
import { t } from '@/i18n';

interface Status {
  active: boolean;
  accounts: number;
}

// Settings > Demo data (demo deployments only). Switches the fictional data set on and off.
// Only rows the switch created are ever removed — see prisma/demo-data.js.
export default function DemoDataCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/demo-data');
      if (res.ok) setStatus(await res.json());
    } catch {
      /* offline — leave the card in its loading state */
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function run(action: 'activate' | 'deactivate') {
    if (action === 'deactivate' && !window.confirm(t('Remove all demo data? Clients, files, accounts, calls, payments, demo users and history that came with the demo are deleted. Anything you added yourself is kept.'))) return;
    setBusy(true);
    try {
      const res = await fetch('/api/demo-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(payload.error || t('Could not change the demo data'));
        return;
      }
      toast.success(action === 'activate' ? t('Demo data is on') : t('Demo data removed'));
      setStatus({ active: payload.active, accounts: payload.accounts });
      // Every other screen caches its lists; a reload is the simplest way to show the change everywhere.
      setTimeout(() => window.location.reload(), 800);
    } catch {
      toast.error(t('Could not reach the server — try again'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-card rounded-xl shadow-card border border-border p-5">
      <div className="flex items-center gap-2 mb-2">
        <FlaskConical size={16} className="text-primary" />
        <h2 className="text-section-header text-foreground">{t('Demo data')}</h2>
      </div>
      <p className="text-xs text-muted-foreground mb-4">
        {t('Fictional clients, accounts, calls, payments and monthly history so there is something to show. Switching it off removes only the demo data — anything you add yourself stays.')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span className={`text-sm font-medium ${status?.active ? 'text-positive' : 'text-muted-foreground'}`}>
          {status === null ? t('Loading…') : status.active ? t('Demo data is on ({0} accounts)', status.accounts) : t('Demo data is off')}
        </span>
        {status && (
          <button
            onClick={() => run(status.active ? 'deactivate' : 'activate')}
            disabled={busy}
            className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all disabled:opacity-60 ${status.active ? 'border border-border text-foreground hover:bg-secondary' : 'bg-primary text-primary-foreground hover:bg-primary/90'}`}
          >
            {busy ? t('Working…') : status.active ? t('Remove demo data') : t('Add demo data')}
          </button>
        )}
      </div>
    </div>
  );
}
