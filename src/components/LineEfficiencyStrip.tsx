"use client";
import React, { useMemo } from 'react';
import type { LoomClientState } from '@/types';

interface LineSummary {
  line: number;
  total: number;
  running: number;
  metres: number;
  efficiency: number | null;
}

/** Shift efficiency per shed line, weighted by observed time. Looms with no line are left out. */
export function summariseLines(looms: LoomClientState[]): LineSummary[] {
  const byLine = new Map<number, LoomClientState[]>();
  for (const l of looms) {
    if (l.lineNumber) byLine.set(l.lineNumber, [...(byLine.get(l.lineNumber) ?? []), l]);
  }
  return [...byLine.entries()]
    .sort(([a], [b]) => a - b)
    .map(([line, own]) => {
      const run = own.reduce((s, l) => s + l.runMsShift, 0);
      const observed = own.reduce((s, l) => s + l.runMsShift + l.stopMsShift, 0);
      return {
        line,
        total: own.length,
        running: own.filter((l) => l.state === 'RUNNING').length,
        metres: own.reduce((s, l) => s + l.metresWoven, 0),
        efficiency: observed > 0 ? Math.round((run / observed) * 1000) / 10 : null,
      };
    });
}

export const LineEfficiencyStrip: React.FC<{
  looms: LoomClientState[];
  selected: number | null;
  onSelect: (line: number | null) => void;
}> = ({ looms, selected, onSelect }) => {
  const lines = useMemo(() => summariseLines(looms), [looms]);
  if (looms.length === 0) return null;
  if (lines.length === 0) {
    return (
      <p className="text-xs text-slate-500 mb-3">
        To see efficiency per line, open a loom&apos;s settings (gear icon) and set its line number.
      </p>
    );
  }
  const unassigned = looms.filter((l) => !l.lineNumber).length;

  return (
    <section aria-label="Efficiency per line" className="mb-3">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 sm:gap-3">
        {lines.map((l) => (
          <button
            key={l.line}
            type="button"
            aria-pressed={selected === l.line}
            title={selected === l.line ? 'Show all lines' : `Show only line ${l.line}`}
            onClick={() => onSelect(selected === l.line ? null : l.line)}
            className={`text-left p-3 rounded-xl border shadow-sm cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
              selected === l.line ? 'bg-slate-900 border-slate-900' : 'bg-white border-slate-200/90 hover:bg-slate-50'
            }`}
          >
            <span className={`text-xs font-medium block ${selected === l.line ? 'text-slate-300' : 'text-slate-500'}`}>Line {l.line}</span>
            <span className={`text-xl font-bold block ${selected === l.line ? 'text-white' : 'text-slate-900'}`}>
              {l.efficiency !== null ? `${l.efficiency.toFixed(1)}%` : '—'}
            </span>
            <span className={`text-[11px] block ${selected === l.line ? 'text-slate-300' : 'text-slate-500'}`}>
              {l.running}/{l.total} running, {Math.round(l.metres).toLocaleString()} m
            </span>
          </button>
        ))}
      </div>
      {unassigned > 0 && (
        <p className="text-[11px] text-slate-500 mt-1.5">
          {unassigned} {unassigned === 1 ? 'loom has' : 'looms have'} no line number yet.
        </p>
      )}
    </section>
  );
};
