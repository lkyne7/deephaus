import { SearchLandingPage, searchPageMetadata } from "@/components/landing/search-landing-page";
import { SEARCH_PAGES } from "@/lib/site/search-pages";

const page = SEARCH_PAGES["quizlet-alternative"];

export const metadata = searchPageMetadata(page);

export default function Page() {
  return <SearchLandingPage page={page} />;
}
