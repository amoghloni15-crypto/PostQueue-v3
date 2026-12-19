import React from 'react';
import { ExternalLink, Heart, MessageCircle } from 'lucide-react';

export interface PhonePreviewProps {
  username?: string;
  sampleComment?: string;
  publicReply?: string;
  openingDmEnabled?: boolean;
  openingDmText?: string;
  openingButtonLabel?: string;
  productMessageText?: string;
  websiteButtonLabel?: string;
  followUpText?: string;
}

export const PhonePreview: React.FC<PhonePreviewProps> = ({
  username = 'myskinvilena',
  sampleComment = 'TRIM',
  publicReply,
  openingDmEnabled = true,
  openingDmText,
  openingButtonLabel,
  productMessageText,
  websiteButtonLabel = 'Shop Now 🛍️',
  followUpText,
}) => {
  return (
    <div className="mx-auto w-[300px] rounded-[28px] border-[3px] border-border bg-surface p-3 shadow-sm">
      {/* Speaker notch */}
      <div className="mx-auto mb-3 h-1.5 w-14 rounded-full bg-border" />

      {/* Instagram header */}
      <div className="mb-3 flex items-center justify-between border-b border-border pb-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-white dark:text-[#101412]">
            {username.slice(0, 2).toUpperCase()}
          </div>
          <div>
            <div className="text-[12px] font-semibold text-text">@{username}</div>
            <div className="text-[10px] text-muted">Instagram Preview</div>
          </div>
        </div>
      </div>

      {/* Comment & public reply section */}
      <div className="mb-3 rounded-[10px] border border-border bg-surface2/60 p-2.5 space-y-2">
        <div className="flex items-start gap-2 text-[11px]">
          <MessageCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted" />
          <div>
            <span className="font-semibold text-text">customer_ig </span>
            <span className="text-text2">{sampleComment}</span>
          </div>
        </div>
        {publicReply && (
          <div className="ml-5 flex items-start gap-1.5 rounded-[8px] bg-surface px-2 py-1.5 text-[11px] border border-border">
            <Heart className="mt-0.5 h-3 w-3 shrink-0 text-error" />
            <div>
              <span className="font-semibold text-text">@{username} </span>
              <span className="text-text2">{publicReply}</span>
            </div>
          </div>
        )}
      </div>

      {/* DM thread */}
      <div className="space-y-2 max-h-[340px] overflow-y-auto pr-0.5">
        {openingDmEnabled && openingDmText && (
          <div className="max-w-[88%] rounded-[12px] border border-border bg-surface2 p-2.5 text-[12px] text-text">
            <div className="whitespace-pre-wrap">{openingDmText}</div>
            {openingButtonLabel && (
              <div className="mt-2 rounded-[8px] border border-accent/30 bg-surface px-2.5 py-1.5 text-center text-[11px] font-medium text-accent">
                {openingButtonLabel}
              </div>
            )}
          </div>
        )}

        {openingDmEnabled && openingButtonLabel && (
          <div className="ml-auto max-w-[75%] rounded-[12px] bg-accent px-3 py-1.5 text-[11px] font-medium text-white dark:text-[#101412]">
            {openingButtonLabel}
          </div>
        )}

        {productMessageText && (
          <div className="max-w-[88%] rounded-[12px] border border-border bg-surface2 p-2.5 text-[12px] text-text">
            <div className="whitespace-pre-wrap">{productMessageText}</div>
            {websiteButtonLabel && (
              <div className="mt-2 flex items-center justify-center gap-1 rounded-[8px] bg-accent px-2.5 py-1.5 text-[11px] font-medium text-white dark:text-[#101412]">
                <span>{websiteButtonLabel}</span>
                <ExternalLink className="h-3 w-3" />
              </div>
            )}
          </div>
        )}

        {followUpText && (
          <div className="max-w-[88%] rounded-[12px] border border-border bg-surface2 p-2.5 text-[12px] text-text">
            <div className="whitespace-pre-wrap">{followUpText}</div>
          </div>
        )}
      </div>
    </div>
  );
};
