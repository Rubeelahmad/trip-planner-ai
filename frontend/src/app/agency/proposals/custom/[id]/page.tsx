"use client";

import { useParams } from "next/navigation";
import CustomProposalEditor from "@/components/agency/proposals/CustomProposalEditor";

export default function EditCustomProposalPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  return <CustomProposalEditor proposalId={id} />;
}
