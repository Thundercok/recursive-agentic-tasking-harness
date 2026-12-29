import { useEffect, useState } from 'react';
import { apiFetch } from '../engine/apiToken';
import type { DocxIntegrityReport } from '../engine/docxIntegrity';

/** The made document against the ones it may come from; null when none is its source or they could not be read. */
export async function compareDocs(output: string, inputs: readonly string[], project = ''): Promise<DocxIntegrityReport | null> {
  const qs = new URLSearchParams({ output, project });
  inputs.forEach((p) => qs.append('input', p));
  const res = await apiFetch(`/api/rat/docx-integrity?${qs.toString()}`).catch(() => null);
  const data = (await res?.json().catch(() => null)) as { ok?: boolean; report?: DocxIntegrityReport | null } | null;
  return data?.ok ? (data.report ?? null) : null;
}

export function useDocxIntegrity(output: string | null, inputs: readonly string[], project: string): DocxIntegrityReport | null {
  const [found, setFound] = useState<{ key: string; report: DocxIntegrityReport | null } | null>(null);
  const key = output && inputs.length > 0 ? JSON.stringify([output, inputs, project]) : '';
  useEffect(() => {
    if (!key) return;
    let gone = false;
    const [out, ins, repo] = JSON.parse(key) as [string, string[], string];
    void compareDocs(out, ins, repo).then((report) => {
      if (!gone) setFound({ key, report });
    });
    return () => {
      gone = true;
    };
  }, [key]);
  return found?.key === key ? found.report : null;
}
