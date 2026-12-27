import type { Metadata } from "next";
import { Suspense } from "react";
import { HistoryView } from "@/views/HistoryView";

export const metadata: Metadata = {
  title: "Production history",
  description: "Past production, stops and efficiency per loom, line and shift for any period.",
  alternates: {
    canonical: "/history",
  },
};

export default function HistoryPage() {
  return (
    <Suspense fallback={<p className="p-5 text-xs text-slate-500">Loading history...</p>}>
      <HistoryView />
    </Suspense>
  );
}
