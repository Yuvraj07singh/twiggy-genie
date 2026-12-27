import { Group } from "@/ui/group";

export const metadata = { title: "Group order | Twiggy Genie", robots: "noindex" };

export default async function GroupPage({ params }: { params: Promise<{ token: string }> }) {
  return <Group token={(await params).token} />;
}
