import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';

interface QRModalProps {
  chunks: string[];
  onClose: () => void;
}

export function QRModal({ chunks, onClose }: QRModalProps) {
  const [idx, setIdx] = useState(0);
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    const chunk = chunks[idx];
    if (!chunk) return;
    QRCode.toDataURL(chunk, {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#f8fafc' },
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(''));
  }, [chunks, idx]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            Air-Gapped QR Export ({idx + 1}/{chunks.length})
          </h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center rounded-xl bg-white p-3">
          {dataUrl ? (
            <img src={dataUrl} alt={`Chunk ${idx + 1}`} className="h-64 w-64" />
          ) : (
            <div className="flex h-64 w-64 items-center justify-center text-xs text-slate-500">
              Generating QR...
            </div>
          )}
        </div>

        <p className="mt-3 break-all rounded-lg bg-slate-950 p-2 font-mono text-[11px] text-emerald-400">
          {chunks[idx]}
        </p>

        {chunks.length > 1 && (
          <div className="mt-4 flex items-center justify-between">
            <button
              onClick={() => setIdx((i) => (i - 1 + chunks.length) % chunks.length)}
              className="flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Prev
            </button>
            <span className="text-xs text-slate-400">
              Segment {idx + 1} of {chunks.length}
            </span>
            <button
              onClick={() => setIdx((i) => (i + 1) % chunks.length)}
              className="flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              Next <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
