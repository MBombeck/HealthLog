import { installPopStateGuards } from "@/lib/navigation/popstate-guard";

// Runs before hydration, so it is ahead of the router's own listener.
installPopStateGuards();
