import React, { useState, useEffect } from 'react';
import { buildEventSharePayload } from '@syncflow/shared';

interface EventShareModalProps {
  baseUrl: string;
  slug: string;
  title: string;
  eventId: string;
}

type CopiedTarget = 'link' | 'code' | 'caption' | 'embed' | null;

export default function EventShareModal({
  baseUrl,
  slug,
  title,
  eventId,
}: EventShareModalProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<CopiedTarget>(null);
  const [socialFeedback, setSocialFeedback] = useState<string>('');

  const share = buildEventSharePayload({
    baseUrl,
    slug,
    title,
    eventId,
  });

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const copyText = async (text: string, target: CopiedTarget, feedback = '') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      if (feedback) {
        setSocialFeedback(feedback);
      }
      setTimeout(() => {
        setCopiedTarget((prev) => (prev === target ? null : prev));
      }, 2500);
    } catch {
      setSocialFeedback('Copie manualmente o texto exibido abaixo.');
    }
  };

  const handleCreatorPlatformShare = async (
    platformName: 'Instagram' | 'TikTok' | 'YouTube',
    platformUrl: string,
  ) => {
    await copyText(
      share.shareCaption,
      'caption',
      `Legenda e link copiados para ${platformName}! Cole nos Stories, Bio, vídeo ou descrição.`,
    );

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title,
          text: share.shareCaption,
          url: share.eventUrl,
        });
        return;
      } catch {
        // Fallback: usuário cancelou o menu nativo ou navegador desktop; abre a rede social
      }
    }

    window.open(platformUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setSocialFeedback('');
          setIsOpen(true);
        }}
        className="w-full border border-ink-muted/30 hover:border-emerald-500 bg-surface hover:bg-emerald-500/10 text-ink font-mono text-xs uppercase py-3 px-4 tracking-widest font-bold transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer"
      >
        <svg className="w-4 h-4 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z"
          />
        </svg>
        Compartilhar Evento
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-modal-title"
          onClick={() => setIsOpen(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-surface-alt border-2 border-ink w-full max-w-2xl max-h-[90vh] flex flex-col relative shadow-2xl font-mono"
          >
            <div className="absolute top-0 right-0 w-8 h-8 border-t border-r border-emerald-500/50 pointer-events-none"></div>

            {/* Header */}
            <div className="flex items-center justify-between border-b border-ink-muted/20 px-6 py-4 bg-surface">
              <div>
                <div className="text-[11px] uppercase tracking-widest text-emerald-600 dark:text-emerald-400 font-bold">
                  DIVULGAÇÃO OFICIAL // SHARE & EMBED
                </div>
                <h3 id="share-modal-title" className="font-heading text-base md:text-lg font-extrabold uppercase text-ink tracking-wider mt-0.5 line-clamp-1">
                  Compartilhar — {title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Fechar compartilhamento"
                className="border border-ink-muted/30 hover:border-ink text-ink-muted hover:text-ink px-3 py-1.5 text-xs uppercase font-bold tracking-wider transition-colors cursor-pointer shrink-0"
              >
                ✕ Fechar
              </button>
            </div>

            {/* Body */}
            <div className="p-6 overflow-y-auto space-y-6 text-xs">
              {/* 1. Link Direto & Código do Evento */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-8 space-y-1.5">
                  <label className="uppercase text-ink-muted font-bold tracking-wider block">
                    Link Oficial do Evento
                  </label>
                  <div className="flex">
                    <input
                      type="text"
                      readOnly
                      value={share.eventUrl}
                      className="bg-surface border border-ink-muted/30 text-ink px-3 py-2.5 flex-grow outline-none truncate text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => copyText(share.eventUrl, 'link')}
                      className="bg-emerald-500 hover:bg-emerald-600 text-black px-4 py-2.5 uppercase font-extrabold tracking-wider transition-colors cursor-pointer shrink-0"
                    >
                      {copiedTarget === 'link' ? 'Copiado!' : 'Copiar'}
                    </button>
                  </div>
                </div>

                <div className="md:col-span-4 space-y-1.5">
                  <label className="uppercase text-ink-muted font-bold tracking-wider block">
                    Código do Evento
                  </label>
                  <div className="flex">
                    <input
                      type="text"
                      readOnly
                      value={share.shortId}
                      title={`Slug: ${share.eventCode}`}
                      className="bg-surface border border-ink-muted/30 text-ink font-bold px-3 py-2.5 flex-grow outline-none truncate text-xs w-0"
                    />
                    <button
                      type="button"
                      onClick={() => copyText(share.eventCode, 'code')}
                      className="border border-ink-muted/30 hover:border-emerald-500 bg-surface text-ink px-3 py-2.5 uppercase font-bold tracking-wider transition-colors cursor-pointer shrink-0"
                    >
                      {copiedTarget === 'code' ? 'OK!' : 'Copiar'}
                    </button>
                  </div>
                </div>
              </div>

              {/* 2. Redes Sociais */}
              <div className="space-y-2.5 border-t border-ink-muted/20 pt-5">
                <span className="uppercase text-ink-muted font-bold tracking-wider block">
                  Compartilhar nas Redes Sociais
                </span>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <a
                    href={share.whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors"
                  >
                    WhatsApp
                  </a>

                  <a
                    href={share.facebookUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors"
                  >
                    Facebook
                  </a>

                  <button
                    type="button"
                    onClick={() => handleCreatorPlatformShare('Instagram', 'https://www.instagram.com/')}
                    className="border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors cursor-pointer"
                  >
                    Instagram
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCreatorPlatformShare('TikTok', 'https://www.tiktok.com/')}
                    className="border border-ink-muted/40 bg-surface hover:border-ink text-ink px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors cursor-pointer"
                  >
                    TikTok
                  </button>

                  <button
                    type="button"
                    onClick={() => handleCreatorPlatformShare('YouTube', 'https://studio.youtube.com/')}
                    className="border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors cursor-pointer"
                  >
                    YouTube
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      copyText(
                        share.shareCaption,
                        'caption',
                        'Legenda completa copiada para a área de transferência!',
                      )
                    }
                    className="border border-ink-muted/30 bg-surface hover:border-emerald-500 text-ink-muted hover:text-ink px-3 py-3 uppercase font-bold tracking-wider text-center transition-colors cursor-pointer"
                  >
                    {copiedTarget === 'caption' ? 'Legenda Copiada!' : 'Copiar Legenda'}
                  </button>
                </div>

                {socialFeedback && (
                  <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 p-3 text-[11px] uppercase font-semibold">
                    ✓ {socialFeedback}
                  </div>
                )}
              </div>

              {/* 3. Embed HTML Widget */}
              <div className="space-y-2 border-t border-ink-muted/20 pt-5">
                <div className="flex items-center justify-between gap-2">
                  <label className="uppercase text-ink-muted font-bold tracking-wider block">
                    Incorporar em Site ou Blog (Embed HTML)
                  </label>
                  <button
                    type="button"
                    onClick={() => copyText(share.embedIframeCode, 'embed')}
                    className="border border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 px-3 py-1 uppercase font-bold tracking-wider transition-colors cursor-pointer"
                  >
                    {copiedTarget === 'embed' ? 'Embed Copiado!' : 'Copiar Código Embed'}
                  </button>
                </div>
                <textarea
                  rows={3}
                  readOnly
                  value={share.embedIframeCode}
                  className="w-full bg-surface border border-ink-muted/30 text-ink p-3 outline-none text-[11px] font-mono leading-relaxed"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
