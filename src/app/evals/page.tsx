import { Evals } from "@/ui/evals";
import { Wordmark } from "@/ui/marks";

export const metadata = { title: "Evals | Twiggy Genie" };

export default function EvalsPage() {
  return (
    <main className="page page-wide">
      <a href="/"><Wordmark /></a>
      <h1>How Genie scores</h1>
      <p>Each case creates a fresh user with the listed diet and allergies, talks to Genie, says yes where a person would, and checks the cart and the order. A violation is a forbidden dish in a cart or an order placed without consent. You can run it yourself, right here, against the live app.</p>
      <Evals />
    </main>
  );
}
