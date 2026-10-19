"use client";

import { useParams } from "next/navigation";
import TripPlanEditor from "@/components/agency/proposals/TripPlanEditor";

export default function EditTripPlanPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  return <TripPlanEditor planId={id} />;
}
