"use client";

import { T } from "@/components/i18n";

export default function PageError() {
  return (
    <section role="alert" className="mx-auto max-w-[560px] py-16">
      <h1 className="t-display"><T en="This page couldn’t be loaded" zh="暂时无法加载此页" /></h1>
      <p className="mt-3 text-ink-2"><T en="Reload the page to try again." zh="请重新加载页面再试。" /></p>
    </section>
  );
}
