"use client";

/* Page and section headings shared by the home-area tabs. */

export function SectionHead({
  title,
  right,
}: {
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 mb-3">
      <h2 className="text-[13.5px] font-semibold tracking-[-0.005em]" style={{ color: "var(--text)" }}>
        {title}
      </h2>
      {right}
    </div>
  );
}

export function PageHead({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle: string;
  right?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 animate-[fadeInUp_0.35s_var(--ease)_both]">
      <div className="min-w-0">
        <h1
          className="[font-family:var(--font-display)] text-[34px] sm:text-[42px] font-normal leading-[1.06] tracking-[-0.005em]"
        >
          {title}
        </h1>
        <p className="text-[14px] sm:text-[14.5px] mt-2" style={{ color: "var(--text-3)" }}>
          {subtitle}
        </p>
      </div>
      {right}
    </header>
  );
}
