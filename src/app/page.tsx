import { currentUser } from "@/http/api";
import { Genie } from "@/ui/genie";
import { Welcome } from "@/ui/welcome";

export const dynamic = "force-dynamic";

export default async function Home() {
  const user = await currentUser();
  return user ? <Genie user={user} /> : <Welcome />;
}
