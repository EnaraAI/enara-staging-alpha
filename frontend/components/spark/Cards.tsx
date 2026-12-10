// Enara Spark cards (docs/ux/UX_REDESIGN_PLAN.md, step 2). Used inside <SparkShell>, whose .spark class
// scopes their styles (spark.css).
import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { sparklinePoints } from './sparkline';

export const SparkCard: React.FC<{
  title?: React.ReactNode;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}> = ({ title, aside, className, children }) => (
  <section className={`sp-card${className ? ` ${className}` : ''}`}>
    {(title || aside) && (
      <div className="sp-card-h">
        {title && <h3>{title}</h3>}
        {aside && <span className="aside">{aside}</span>}
      </div>
    )}
    <div className="sp-card-b">{children}</div>
  </section>
);

export const Sparkline: React.FC<{ values: number[]; color?: string; width?: number; height?: number; className?: string }> = ({
  values, color = 'var(--electric)', width = 90, height = 34, className,
}) => {
  const points = sparklinePoints(values, width, height);
  if (!points) return null;
  return (
    <svg className={className} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
};

/** A change, e.g. "▲ 5 pts". `good` says whether this change is good news (more students at risk is bad). */
export const Delta: React.FC<{ label: string; direction: 'up' | 'down' | 'flat'; good?: boolean }> = ({ label, direction, good }) => {
  const tone = direction === 'flat' || good === undefined ? 'flat' : good ? 'good' : 'bad';
  const arrow = direction === 'up' ? '▲' : direction === 'down' ? '▼' : '•';
  return <span className={`sp-pill ${tone}`}><span aria-hidden="true">{arrow}</span>{label}</span>;
};

export const KpiCard: React.FC<{
  label: string;
  value: React.ReactNode;
  icon: LucideIcon;
  delta?: { label: string; direction: 'up' | 'down' | 'flat'; good?: boolean };
  note?: React.ReactNode;
  trend?: number[];
  /** 'warn' draws attention (e.g. students at risk); 'ai' marks numbers about the AI tutor. */
  tone?: 'default' | 'warn' | 'ai';
}> = ({ label, value, icon: Icon, delta, note, trend, tone = 'default' }) => {
  const trendColor = tone === 'warn' ? 'var(--warning)' : tone === 'ai' ? 'var(--violet)' : 'var(--electric)';
  return (
    <div className={`sp-card sp-kpi${tone === 'warn' ? ' warn' : ''}`}>
      <div className="hd">
        <span className={`sp-ico${tone === 'ai' ? ' ai' : ''}`}><Icon size={17} /></span>
        <span className="l">{label}</span>
      </div>
      <div className="v">{value}</div>
      {(delta || note) && (
        <div className="ft">
          {delta && <Delta {...delta} />}
          {note}
        </div>
      )}
      {trend && <Sparkline className="trend" values={trend} color={trendColor} />}
    </div>
  );
};

export const SparkBadge: React.FC<{ tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'ai'; children: React.ReactNode }> = ({
  tone = 'neutral', children,
}) => <span className={`sp-badge${tone === 'neutral' ? '' : ` ${tone}`}`}>{children}</span>;

/** A section's tabs (e.g. Home: Today · Study plan). Hidden when the section has a single page. */
export const SparkTabs: React.FC<{ tabs: { id: string; label: string }[]; active: string; onSelect: (id: string) => void; label: string }> = ({
  tabs, active, onSelect, label,
}) => {
  if (tabs.length < 2) return null;
  return (
    <div className="sp-tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === active} data-tab={t.id} onClick={() => onSelect(t.id)}>{t.label}</button>
      ))}
    </div>
  );
};

/** A thin progress bar (0–100). */
export const SparkProgress: React.FC<{ value: number; label: string; color?: string }> = ({ value, label, color }) => {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div className="sp-progress" role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <i style={{ width: `${v}%`, ...(color ? { background: color } : {}) }} />
    </div>
  );
};
