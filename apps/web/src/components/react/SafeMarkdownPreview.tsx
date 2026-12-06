import React from "react";
import {
  parseSafeMarkdownBlocks,
  type SafeInlineToken,
} from "@syncflow/shared";

interface SafeMarkdownPreviewProps {
  markdown?: string | null;
  emptyText?: string;
  className?: string;
}

function renderInlineTokens(tokens: SafeInlineToken[]): React.ReactNode {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case "bold":
        return (
          <strong key={idx} className="font-bold text-ink">
            {token.value}
          </strong>
        );
      case "italic":
        return (
          <em key={idx} className="italic">
            {token.value}
          </em>
        );
      case "code":
        return (
          <code
            key={idx}
            className="bg-surface-alt border border-ink-muted/20 px-1.5 py-0.5 font-mono text-xs"
          >
            {token.value}
          </code>
        );
      case "link":
        return (
          <a
            key={idx}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-emerald-500 underline hover:text-emerald-400"
          >
            {token.label}
          </a>
        );
      default:
        return <React.Fragment key={idx}>{token.value}</React.Fragment>;
    }
  });
}

export default function SafeMarkdownPreview({
  markdown,
  emptyText = "Nenhum texto inserido.",
  className = "",
}: SafeMarkdownPreviewProps) {
  const source = markdown && markdown.trim() ? markdown : emptyText;
  const blocks = parseSafeMarkdownBlocks(source);

  return (
    <div className={`space-y-3 ${className}`.trim()}>
      {blocks.map((block, idx) => {
        if (block.type === "heading") {
          if (block.level === 1) {
            return (
              <h1
                key={idx}
                className="font-heading text-base md:text-lg font-bold uppercase tracking-wider text-ink"
              >
                {renderInlineTokens(block.tokens)}
              </h1>
            );
          }
          if (block.level === 2) {
            return (
              <h2
                key={idx}
                className="font-heading text-sm md:text-base font-bold uppercase tracking-wider text-ink"
              >
                {renderInlineTokens(block.tokens)}
              </h2>
            );
          }
          return (
            <h3
              key={idx}
              className="font-heading text-xs md:text-sm font-bold uppercase tracking-wider text-ink"
            >
              {renderInlineTokens(block.tokens)}
            </h3>
          );
        }

        if (block.type === "list") {
          return (
            <ul key={idx} className="list-disc pl-5 space-y-1">
              {block.items.map((itemTokens, itemIdx) => (
                <li key={itemIdx}>{renderInlineTokens(itemTokens)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === "blockquote") {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-emerald-500 pl-3 italic text-ink-muted"
            >
              {renderInlineTokens(block.tokens)}
            </blockquote>
          );
        }

        return (
          <p key={idx} className="leading-relaxed">
            {renderInlineTokens(block.tokens)}
          </p>
        );
      })}
    </div>
  );
}
