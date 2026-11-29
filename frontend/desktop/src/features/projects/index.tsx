import { WorkspaceIntro } from "../../layouts/WorkspaceIntro";

const SCOPE = [
  "Projects that link a local folder, Git repository, chats and Studio sessions",
  "Project instructions and project-scoped memory",
  "Isolation between projects unless context is explicitly shared",
];

export default function ProjectsWorkspace() {
  return <WorkspaceIntro id="projects" milestone={5} scope={SCOPE} />;
}
