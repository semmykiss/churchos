import DirectoryJoin from "@/components/app/invite/directory-join";

export const metadata = {
  title: "Add your details — ChurchOS",
  description: "Add your details to the church directory.",
  robots: { index: false, follow: false },
};

export default async function JoinUsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <DirectoryJoin token={token} />;
}
