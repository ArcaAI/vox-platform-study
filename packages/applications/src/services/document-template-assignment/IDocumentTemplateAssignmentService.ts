import type {
  CreateDocumentTemplateAssignmentRequest,
  DocumentTemplateAssignmentResolutionResponse,
  DocumentTemplateAssignmentResponse,
  ListDocumentTemplateAssignmentsQuery,
  ResolveDocumentTemplateAssignmentQuery,
  UpdateDocumentTemplateAssignmentRequest,
} from './dto';

export const IDocumentTemplateAssignmentService = Symbol('IDocumentTemplateAssignmentService');

/**
 * TASK-1102 AC-1 / AC-13 — the ADMIN surface over `DocumentTemplateAssignment`
 * (`admin/document-template-assignments`). The caller's own bindings are L-AUTHZ's
 * self-service, in the same folder.
 */
export interface IDocumentTemplateAssignmentService {
  list(query?: ListDocumentTemplateAssignmentsQuery): Promise<DocumentTemplateAssignmentResponse[]>;
  getById(id: string): Promise<DocumentTemplateAssignmentResponse>;
  /** 409 on a live duplicate key; 400 on a bad key shape / unservable slug; 404 on a foreign doctor or department. */
  create(dto: CreateDocumentTemplateAssignmentRequest): Promise<DocumentTemplateAssignmentResponse>;
  /** Only `documentTemplateSlug` is editable. `expectedVersion` is the `If-Match` value. */
  update(id: string, dto: UpdateDocumentTemplateAssignmentRequest, expectedVersion?: number): Promise<DocumentTemplateAssignmentResponse>;
  remove(id: string, expectedVersion?: number): Promise<DocumentTemplateAssignmentResponse>;
  /** Dry run of the AC-2 chain for a synthetic subject. Writes nothing. */
  resolve(query: ResolveDocumentTemplateAssignmentQuery): Promise<DocumentTemplateAssignmentResolutionResponse>;
}
