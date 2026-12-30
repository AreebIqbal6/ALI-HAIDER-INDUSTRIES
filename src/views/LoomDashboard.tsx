"use client";
import React, { useState } from 'react';
import { useTelemetry } from '../contexts/TelemetryContext';
import {
  ArrowLeft,
  List,
  Cpu,
  AlertCircle,
  CheckCircle2,
  LineChart,
  Wrench,
  History,
  Tag,
  Zap,
  Table2,
} from 'lucide-react';
import { HardwarePinInspector } from '../components/omniplus/HardwarePinInspector';
import Link from 'next/link';
import { TrendsPanel } from '../components/trends/TrendsPanel';
import { ShiftComparisonTable } from '../components/trends/ShiftComparisonTable';
import { StopHistory } from '../components/trends/StopHistory';
import { MaintenancePanel } from '../components/maintenance/MaintenancePanel';
import { OPERATOR_REASON_LABELS } from '../types';

type Tab = 'subsystems' | 'shifts' | 'hardware' | 'trends' | 'logs' | 'maintenance';

export const LoomDashboard: React.FC = () => {
  const { looms, selectedMachineId, setSelectedMachineId } = useTelemetry();

  const [activeTab, setActiveTab] = useState<Tab>('subsystems');

  const loom = selectedMachineId !== 'GLOBAL' ? looms[selectedMachineId] : null;
  const isStopped = Boolean(loom && loom.state === 'STOPPED');

  if (!loom) {
    return (
      <div className="p-6 sm:p-8 text-center text-slate-800 flex flex-col items-center justify-center min-h-[50vh]">
        <p className="mb-4 font-medium text-sm">
          No machine selected or machine not found on bus.
        </p>
        <button
          type="button"
          onClick={() => setSelectedMachineId('GLOBAL')}
          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold cursor-pointer shadow-sm transition-colors"
        >
          Return to Fleet Matrix
        </button>
      </div>
    );
  }

  const isRunning = loom.state === 'RUNNING';
  const isOffline = loom.state === 'OFFLINE';

  const formatStopCategory = (cat: string | null) => {
    switch (cat) {
      case 'WARP':
        return 'Warp drop-wire contact (TSF load-cell break)';
      case 'FILLING':
        return 'Weft optical detector FD1 (arrival failure)';
      case 'SELVEDGE':
        return 'ELSY leno selvedge break';
      case 'OTHER':
        return 'Other mechanical / manual stop';
      default:
        return isStopped ? 'Unclassified stoppage' : 'Machine operating normally';
    }
  };

  const formatKarachiTime = (iso?: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Karachi',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(d);
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-56px)] bg-[#e8ebf0]">
      {/* Top Breadcrumb & Inspection Header */}
      <div className="bg-white border-b border-slate-300 px-3 sm:px-4 py-2.5 sm:py-3 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap min-w-0">
          <button
            type="button"
            onClick={() => setSelectedMachineId('GLOBAL')}
            className="flex items-center gap-1 px-2.5 py-1.5 min-h-[36px] bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-700 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft size={15} />
            <span className="hidden sm:inline">Fleet</span> Grid
          </button>

          <div className="h-5 w-px bg-slate-200 hidden sm:block" />

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight leading-none">
              Loom #{loom.loomNumber ?? '—'}
            </h1>
            <span className="text-[11px] sm:text-xs font-mono font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
              {loom.machineId}
            </span>
            <span className="text-[10px] sm:text-xs font-medium px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
              {loom.family}
            </span>
            <span className="text-[10px] font-mono font-medium px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
              {loom.sources.join(', ')}
            </span>
          </div>
        </div>

        {/* Live Status Pill (Strictly Read-Only) */}
        <div className="flex items-center gap-2 self-start md:self-auto flex-wrap">
          <div
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 border ${
              isRunning
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                : isOffline
                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                  : 'bg-red-50 text-red-800 border-red-300'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isRunning ? 'bg-emerald-500' : isOffline ? 'bg-slate-400' : 'bg-red-500'
              }`}
            />
            <span>
              {isRunning
                ? 'Running'
                : isOffline
                  ? 'Offline'
                  : `Stopped: ${loom.stopCategory || 'Unknown'}`}
            </span>
          </div>

          <div className="text-[11px] font-mono text-slate-500 hidden lg:block">
            {loom.setRpm} RPM Set • {loom.weftDensityPicksPerCm} p/cm{' '}
            {loom.ipAddress ? `• ${loom.ipAddress}` : ''}
          </div>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="bg-white px-2 sm:px-4 border-b border-slate-200 flex gap-1 sm:gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden py-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('subsystems')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'subsystems'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Cpu size={14} />
          <span>Operational Overview</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('shifts')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'shifts'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Table2 size={14} />
          <span>Shifts</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('hardware')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'hardware'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Zap size={14} />
          <span>Hardware Diagnostics</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('logs')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'logs'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <List size={14} />
          <span>Stop History</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('trends')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'trends'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <LineChart size={14} />
          <span>Trends</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('maintenance')}
          className={`flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            activeTab === 'maintenance'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
          }`}
        >
          <Wrench size={14} />
          <span>Maintenance</span>
        </button>
        <Link
          href={`/history?${new URLSearchParams({ machineId: loom.machineId })}`}
          className="flex items-center gap-1.5 py-2 min-h-[40px] px-3 rounded-lg text-xs font-medium whitespace-nowrap text-blue-700 hover:bg-blue-50"
        >
          <History size={14} />
          <span>Full history</span>
        </Link>
      </div>

      {/* Main Tab Views */}
      <div className="flex-1 overflow-y-auto overscroll-y-contain p-2.5 sm:p-5">
        {activeTab === 'subsystems' && (
          <div className="space-y-4 sm:space-y-6 max-w-5xl mx-auto">
            {/* Stoppage Banner */}
            {isStopped && (
              <div className="p-3 sm:p-4 bg-red-100/90 border border-red-300 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-sm">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="text-red-600 flex-shrink-0 mt-0.5" size={18} />
                  <div>
                    <h2 className="text-xs sm:text-sm font-semibold text-red-900 leading-tight">
                      Active stoppage: {loom.stopCategory || 'Unclassified'}
                    </h2>
                    <p className="text-[11px] text-red-800 mt-0.5">
                      Cause: <strong>{formatStopCategory(loom.stopCategory)}</strong> • Since:{' '}
                      {formatKarachiTime(loom.since)}
                    </p>
                  </div>
                </div>

                {loom.operatorReasonCode ? (
                  <div className="self-start sm:self-auto px-2.5 py-1 rounded-lg bg-amber-100 border border-amber-300 text-[11px] font-mono font-semibold text-amber-900 flex items-center gap-1">
                    <CheckCircle2 size={13} className="text-amber-700" />
                    <span>
                      [{loom.operatorReasonCode}] {OPERATOR_REASON_LABELS[loom.operatorReasonCode]}
                    </span>
                  </div>
                ) : loom.isLongStop ? (
                  <div className="self-start sm:self-auto flex items-center gap-1.5 text-xs font-semibold text-red-700">
                    <Tag size={14} />
                    <span>Long stop (&gt;5m) — reason required</span>
                  </div>
                ) : null}
              </div>
            )}

            {/* Quick KPI Overview */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-sm">
                <span className="text-xs font-medium text-slate-500 block">Pick rate (RPM)</span>
                <div className="text-xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {loom.rpm}
                </div>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  {loom.setRpm} RPM rated
                </span>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-sm">
                <span className="text-xs font-medium text-slate-500 block">Efficiency</span>
                <div className="text-xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {loom.efficiencyPercentage !== null
                    ? `${loom.efficiencyPercentage.toFixed(1)}%`
                    : '—'}
                </div>
                <span className="text-[11px] text-slate-500 font-mono block mt-0.5">
                  Run: {(loom.runMsShift / 3600000).toFixed(1)}h
                </span>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-sm">
                <span className="text-xs font-medium text-slate-500 block">Meters woven</span>
                <div className="text-xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {loom.metresWoven.toFixed(1)} m
                </div>
                <span className="text-[11px] text-slate-500 font-mono block mt-0.5">
                  {(loom.picksDeltaShift || loom.picksTotal).toLocaleString()} picks
                </span>
              </div>

              <div className="bg-white p-3.5 rounded-xl border border-slate-200/90 shadow-sm">
                <span className="text-xs font-medium text-slate-500 block">Stop frequency</span>
                <div className="text-xl sm:text-3xl font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                  {loom.cmpx.toFixed(2)}
                </div>
                <span className="text-[11px] text-slate-500 block mt-0.5">
                  Warp: {loom.stopsShift.WARP} • Weft: {loom.stopsShift.FILLING}
                </span>
              </div>
            </div>

            {/* Hardware Pin Diagnostics */}
            <HardwarePinInspector loom={loom} />
          </div>
        )}

        {activeTab === 'shifts' && (
          <div className="max-w-5xl mx-auto">
            <ShiftComparisonTable
              machineId={loom.machineId}
              title={`Production shift monitoring — Loom #${loom.loomNumber ?? '—'}`}
            />
          </div>
        )}

        {activeTab === 'hardware' && (
          <div className="max-w-5xl mx-auto">
            <HardwarePinInspector loom={loom} />
          </div>
        )}

        {activeTab === 'trends' && (
          <div className="max-w-5xl mx-auto">
            <TrendsPanel machineId={loom.machineId} />
            <Link
              href={`/history?${new URLSearchParams({ machineId: loom.machineId })}`}
              className="inline-block mt-3 text-xs font-semibold text-blue-700 hover:underline"
            >
              Full production history for this loom (any dates, by shift or day) →
            </Link>
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="max-w-5xl mx-auto">
            <StopHistory machineId={loom.machineId} />
          </div>
        )}

        {activeTab === 'maintenance' && (
          <div className="max-w-5xl mx-auto">
            <MaintenancePanel machineId={loom.machineId} />
          </div>
        )}
      </div>
    </div>
  );
};
