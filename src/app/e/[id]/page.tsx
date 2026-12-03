import PublicRsvp from "@/components/public/public-rsvp";

export const metadata = {
  title: "Register — ChurchOS",
  description: "Register for a church event.",
  robots: { index: false, follow: false },
};

export default async function PublicEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PublicRsvp eventId={decodeURIComponent(id)} />;
}
