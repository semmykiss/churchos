import GuestJoin from "@/components/app/meetings/guest-join";

export const metadata = {
  title: "Join meeting — Grace ChMS",
  description: "Join a meeting hosted by your church.",
  robots: { index: false, follow: false },
};

export default async function GuestJoinPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <GuestJoin meetingId={id} />;
}
