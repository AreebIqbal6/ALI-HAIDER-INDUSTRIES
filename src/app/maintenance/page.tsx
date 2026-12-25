import type { Metadata } from "next";
import { MaintenancePanel } from "@/components/maintenance/MaintenancePanel";

export const metadata: Metadata = {
  title: "Maintenance",
  description: "Oil-change and service reminders from real loom running hours, with full service history.",
  alternates: {
    canonical: "/maintenance",
  },
};

export default function MaintenancePage() {
  return (
    <div className="p-2.5 sm:p-5 space-y-3.5 h-[calc(100dvh-56px)] overflow-y-auto overscroll-y-contain bg-[#e8ebf0]">
      <div>
        <h1 className="text-lg sm:text-2xl font-bold text-slate-900 tracking-tight leading-tight">Maintenance</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Running-hour intervals count only the time a loom is actually weaving.
        </p>
      </div>
      <MaintenancePanel />
    </div>
  );
}
