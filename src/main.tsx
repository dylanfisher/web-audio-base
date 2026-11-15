/**
 * @role The entry point: the one place the React root is constructed, and the only file that
 *   belongs to no tier.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

createRoot(root).render(<StrictMode />);
