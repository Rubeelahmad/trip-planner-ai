import type { Metadata } from "next";
import ResetPasswordForm from "./ResetPasswordForm";

// The link carries a one-time secret in its query string: keep it out of Referer headers and search results.
export const metadata: Metadata = {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { token } = await searchParams;
  return <ResetPasswordForm token={typeof token === "string" ? token : ""} />;
}
