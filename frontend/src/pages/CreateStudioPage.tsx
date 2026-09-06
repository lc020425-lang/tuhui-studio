import { CreationStudio } from '../features/creation/CreationStudio';

/** /create uses the authoritative creation workspace, never the legacy experimental draft. */
export function CreateStudioPage() { return <CreationStudio />; }
