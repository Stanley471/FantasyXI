"use client";

import React from "react";
import { useLocale } from "@/context/LocaleContext";
import { resolveLocale } from "@/lib/i18n/messages";

export const LocaleSwitcher: React.FC<{ className?: string }> = ({ className = "" }) => {
  const { locale, setLocale, t, supportedLocales } = useLocale();

  return (
    <label className={`inline-flex items-center gap-1.5 ${className}`}>
      <span className="sr-only">{t("header.localeLabel")}</span>
      <select
        data-testid="locale-switcher"
        aria-label={t("header.localeLabel")}
        value={locale}
        onChange={(e) => setLocale(resolveLocale(e.target.value))}
        className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 focus:outline-none focus:ring-1 focus:ring-[#37003c] cursor-pointer"
      >
        {supportedLocales.map((opt) => (
          <option key={opt.code} value={opt.code}>
            {opt.code.toUpperCase()} · {opt.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
};
