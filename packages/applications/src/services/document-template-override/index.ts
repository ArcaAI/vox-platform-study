export * from './dto';
export * from './IDocumentTemplateOverrideService';
export * from './document-template-override.service';
export * from './document-template-override.service.module';
// The clinician self-service half lives beside the admin assignment service (L-ADM's folder),
// re-exported here so the gateway imports both from `@arcaai/applications`.
export {
  ANY_VISIT_TYPE_PATH_KEY,
  DocumentTemplateAssignmentSelfService,
  IDocumentTemplateAssignmentSelfService,
  type SelfServiceCaller,
} from '../document-template-assignment/document-template-assignment-self.service';
