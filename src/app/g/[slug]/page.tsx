import PublicGive from "@/components/public/public-give";

export const metadata = {
  title: "Give — ChurchOS",
  description: "Give securely to your church.",
  robots: { index: false, follow: false },
};

export default async function PublicGivingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PublicGive slug={decodeURIComponent(slug)} />;
}
