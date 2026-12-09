import { Link } from "wouter";
import { PageMessage } from "@/components/PageMessage";
import { homeHref } from "@/links";

export function NotFoundPage() {
  return (
    <PageMessage title="Page not found">
      <Link className="hover:underline" href={homeHref}>
        Back to the control room
      </Link>
    </PageMessage>
  );
}
