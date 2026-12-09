"use client";

import { createContext, useContext, type ReactNode } from "react";

export const ImmersionContext = createContext<number>(1);

export function ImmersionProvider({ level, children }: { level: number; children: ReactNode }) {
  return <ImmersionContext.Provider value={level}>{children}</ImmersionContext.Provider>;
}

export function useImmersion(): number {
  return useContext(ImmersionContext);
}

export function useBilingual(): boolean {
  return useContext(ImmersionContext) <= 2;
}

export function T({
  en,
  zh,
  className,
  stack,
}: {
  en: ReactNode;
  zh?: ReactNode;
  className?: string;
  stack?: boolean;
}) {
  const bilingual = useBilingual();
  if (zh && bilingual) {
    if (stack) {
      return (
        <span className={`flex flex-col items-center leading-tight ${className ?? ""}`}>
          {en}
          <span className="text-[10px] font-medium tracking-normal opacity-[0.72]">{zh}</span>
        </span>
      );
    }
    return (
      <span className={className}>
        {en}
        <span className="ml-2 text-[12px] font-medium tracking-normal opacity-[0.72]">{zh}</span>
      </span>
    );
  }
  return <span className={className}>{en}</span>;
}
