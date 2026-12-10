import InviteAccept from "@/components/app/invite/invite-accept";

export const metadata = {
  title: "Accept invitation — ChurchOS",
  description: "Accept your invitation and create your ChurchOS account.",
  robots: { index: false, follow: false },
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <InviteAccept token={token} />;
}
