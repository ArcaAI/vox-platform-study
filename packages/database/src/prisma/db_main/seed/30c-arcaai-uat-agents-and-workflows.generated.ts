/**
 * GENERATED FILE — DO NOT EDIT BY HAND.
 *
 * Produced by `scripts/regen-workflow-seeds.ts` (`pnpm --filter @arcaai/database seed:regen:workflows`)
 * from the REAL `validate()` / `compile()` / `registryChecksum()` / `publishFindings()` in
 * `packages/workflow-contract`, against the graphs authored in `30c-arcaai-uat-agents-and-workflows.ts`.
 *
 * Every value here is engine output. Editing one by hand would assert a compiler verdict that no
 * compiler ever reached — and `task-1140-uat-agents-workflows.test.ts` re-runs the engine and compares.
 */
import type { GeneratedWorkflowBlob } from './28-workflow-library.generated';

export const REGISTRY_CHECKSUM: string = "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1";

export const ARCAAI_UAT_GENERATED: Readonly<Record<string, GeneratedWorkflowBlob>> = {
  "ARCAAI_UAT:uat-bren-consultation": {
    "graphChecksum": "b633b3d12074ebe74eb466c30c0268e89a322db3904cf789c3ed51a2376e461e",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-7ce6-7dc8-96c1-c6c9cf94fcd6",
      "slug": "uat-bren-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-bren-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_bren_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-bren-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_bren_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-7479-7276-b4b7-d6631053d960",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-756a-721f-bd21-43368e5bd952",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "3c5cacc2a5944e2af51e73699c01a27340e8edb13be81b8a99a0ec345fcb9c40"
    }
  },
  "ARCAAI_UAT:uat-derm-consultation": {
    "graphChecksum": "1a30a5aef12308712622bd29445a3222d13f6325f37e49d37236c80ba4318eae",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-809e-7444-a157-953ce36aafb9",
      "slug": "uat-derm-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-derm-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_derm_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-derm-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_derm_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-7758-7e71-a4da-4bdff242230e",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-7834-75bb-bf5d-a69163fdae20",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "c4059e08db2902c15aef652a8529fdad8c41d213a79ad0b67194f93bfc8ca85f"
    }
  },
  "ARCAAI_UAT:uat-diet-consultation": {
    "graphChecksum": "f94bd236c49d407cc09c939e5fdc306a9e27d44f39d45878a5056bc729f55819",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-8419-7b60-91d8-62743c3817eb",
      "slug": "uat-diet-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-diet-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_diet_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-diet-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_diet_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-7a08-70ef-834c-cf022827d3ee",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-7af6-7fab-977a-e512f588db73",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "610ac4da3b4d0bbf27c2a92e670fb7821e3febe8f6b5e0e7ab8319fe52eeded8"
    }
  },
  "ARCAAI_UAT:uat-gen-consultation": {
    "graphChecksum": "fbb0dfd60197d1179658dd994a1935650e6741aa612b158cb779b14d542f8b3d",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b3f-cd0b-7ba7-a006-a94771fa2cf0",
      "slug": "uat-gen-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-gen-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_gen_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-gen-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_gen_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-623d-7a03-870a-a22711152ed2",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-6326-7873-ba2b-15305c5a35cf",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "e7fe7de5d1ea1bcde5a9cfa15beb28d6bd7ad2795867dc35b22d61b0f30b85bc"
    }
  },
  "ARCAAI_UAT:uat-heme-consultation": {
    "graphChecksum": "4932bab4a6e14ab1cd6259beab636a59f3964cb7f3090c9a7ec45076d3370345",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-7967-78ac-8252-2a27c3026741",
      "slug": "uat-heme-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-heme-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_heme_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-heme-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_heme_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-71a8-7c87-b154-d4b73e9d8c45",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-7297-7e03-bbf3-8d6fd7fe4a1c",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "2c23302989c2c826067e6f7b9b19eb5811634470044b55a644eb60bcaeb9c025"
    }
  },
  "ARCAAI_UAT:uat-neph-consultation": {
    "graphChecksum": "82a458284b58bdbdd5aa51e95381c8527683cdffecc09a2b375faa6de2d990e4",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-87a8-7cf6-beaf-8d116ff5319d",
      "slug": "uat-neph-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-neph-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_neph_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-neph-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_neph_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-7cf1-7be4-82d5-afc6e650fa23",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-7ddc-7a85-8b0b-ffc301f016fa",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "24e296f9e9e0496982f84d008f567fb37efa72305b8cb15aece2a0a9deb672c0"
    }
  },
  "ARCAAI_UAT:uat-neur-consultation": {
    "graphChecksum": "25ccb79b84f439fc98358e955f1f8d2e4a13dfd8806c1158d5ad45531f838998",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-711d-78e8-936a-c671440d34b1",
      "slug": "uat-neur-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-neur-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_neur_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-neur-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_neur_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-6b01-7d33-8ab5-9445ee7294d1",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-6c24-7e6e-b05a-22f467aaaf2b",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "48c7a6e0fc25171cbe0410f922bf6ecf80949f3673e260bf11c762a1aa8ab198"
    }
  },
  "ARCAAI_UAT:uat-orth-consultation": {
    "graphChecksum": "e6efa0e7aea4b1d160e50ea23c2adc5ef777542982e4a18321eaa6732f4227e8",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-74c5-7263-b196-c177e4c909d6",
      "slug": "uat-orth-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-orth-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_orth_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-orth-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_orth_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-6e4c-7d31-8420-8802fa006d8d",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-6fa6-7cdd-9ea5-906a1c12c617",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "246643461048a546f2705a2bc19f89eeaabc10e1e9f5caeccdbcd58bc410105c"
    }
  },
  "ARCAAI_UAT:uat-rheum-consultation": {
    "graphChecksum": "dafc2d75318633cdf7018ec708229d5dae1b1bb87f6abd55f346c9329250b95d",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-6d84-7b09-9160-a9b9b6ffcaf6",
      "slug": "uat-rheum-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-rheum-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_rheum_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-rheum-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_rheum_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-6810-7154-8492-462692a34f9f",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-6902-7193-9406-b28738dadb8b",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "2774190243973c8c7a79ed5d8025854d5a178e0d4a51a7863c6a5ed1304a1b72"
    }
  },
  "ARCAAI_UAT:uat-sonc-consultation": {
    "graphChecksum": "0cb92ecd94690aa721c10ec5e28e3a3766d3c6adf2be26f2d085ea0a3cb04fb4",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-8bca-77b5-9bde-9d2f708bdc9b",
      "slug": "uat-sonc-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-sonc-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_sonc_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-sonc-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_sonc_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-7fba-72c4-965d-6b987b9df352",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-80be-73f1-b92b-67ad538d9d75",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "9d659adcbee07619752870d0da2a6b8425fd34a5db3ab5f1abeab7591426c352"
    }
  },
  "ARCAAI_UAT:uat-surg-consultation": {
    "graphChecksum": "18b87c2fc000fb8b1d73f387f0debae01216bb533fcd7522a0a561e75034f51f",
    "validationReport": {
      "reportVersion": 1,
      "ok": true,
      "findings": [],
      "ruleSetVersion": 1,
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "evaluatedAt": "2026-09-08T00:00:00.000Z"
    },
    "compiledConfig": {
      "formatVersion": 1,
      "definitionId": "01a19b42-694d-7da3-a8e6-ee24fd0ecfa7",
      "slug": "uat-surg-consultation",
      "versionNumber": 1,
      "tenantId": "01a19875-be86-7b6d-a38a-0bba2d846d90",
      "paletteKey": "core",
      "compiledAt": "2026-09-08T00:00:00.000Z",
      "compilerVersion": "0.1.0",
      "registryChecksum": "52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1",
      "ruleSetVersion": 1,
      "stages": [
        {
          "stageIndex": 0,
          "nodes": [
            {
              "nodeId": "n_trigger",
              "type": "core.trigger",
              "activity": "interpreter.core_trigger",
              "config": {
                "kinds": [
                  "consultation",
                  "api"
                ],
                "contextSchema": {
                  "contextSchemaId": "01a19880-431c-7389-913f-d017f2c738e6",
                  "resolved": {
                    "type": "object",
                    "additionalProperties": false,
                    "properties": {
                      "audio_stream": {
                        "type": "object",
                        "properties": {
                          "sttSessionId": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "encounter": {
                        "type": "object",
                        "required": [
                          "doctor_id",
                          "event_id",
                          "department_code",
                          "visit_type"
                        ],
                        "properties": {
                          "event_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "EMR encounter/appointment id (idempotency key for open)."
                          },
                          "doctor_id": {
                            "type": "string",
                            "minLength": 1,
                            "description": "Clinician staff id (ALaaS consultantId). HOPE finds-or-provisions the user by UserProfile.staffId."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "new-visit = new / referral; revisit = follow-up / review."
                          },
                          "appointment_at": {
                            "type": "string",
                            "description": "Scheduled date-time (ISO 8601)."
                          },
                          "department_code": {
                            "type": "string",
                            "minLength": 1,
                            "description": "HOPE department code: GEN, SURG, RHEUM, NEUR, ORTH, HEME, BREN, DERM, DIET, NEPH, SONC."
                          },
                          "department_name": {
                            "type": "string",
                            "description": "EMR department display name; informational."
                          },
                          "doctor_last_name": {
                            "type": "string",
                            "description": "Clinician family name, used when HOPE provisions the user."
                          },
                          "doctor_first_name": {
                            "type": "string",
                            "description": "Clinician given name, used when HOPE provisions the user."
                          }
                        }
                      },
                      "patient": {
                        "type": "object",
                        "required": [
                          "patient_name"
                        ],
                        "properties": {
                          "age": {
                            "type": "string",
                            "description": "Age as the EMR states it, e.g. \"58 years\"."
                          },
                          "dob": {
                            "type": "string",
                            "description": "Date of birth, YYYY-MM-DD."
                          },
                          "mrn": {
                            "type": "string",
                            "description": "Hospital medical record number."
                          },
                          "gender": {
                            "enum": [
                              "male",
                              "female",
                              "other",
                              "unknown"
                            ],
                            "type": "string"
                          },
                          "patient_name": {
                            "type": "string",
                            "minLength": 1
                          }
                        }
                      },
                      "vitals": {
                        "type": "object",
                        "properties": {
                          "bmi": {
                            "type": "number"
                          },
                          "notes": {
                            "type": "string"
                          },
                          "heightCm": {
                            "type": "number"
                          },
                          "weightKg": {
                            "type": "number"
                          },
                          "heartRate": {
                            "type": "number",
                            "description": "Beats per minute."
                          },
                          "painScore": {
                            "type": "integer",
                            "description": "0-10."
                          },
                          "recordedAt": {
                            "type": "string",
                            "description": "ISO-8601 timestamp of the observation set."
                          },
                          "temperature": {
                            "type": "number",
                            "description": "Degrees Celsius."
                          },
                          "bloodGlucose": {
                            "type": "number",
                            "description": "mg/dL."
                          },
                          "bloodPressure": {
                            "type": "string",
                            "description": "Systolic/diastolic, e.g. \"128/82\"."
                          },
                          "respiratoryRate": {
                            "type": "number",
                            "description": "Breaths per minute."
                          },
                          "oxygenSaturation": {
                            "type": "number",
                            "description": "SpO2 as a percentage."
                          }
                        }
                      },
                      "investigations": {
                        "type": "object",
                        "properties": {
                          "results": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "name",
                                "value"
                              ],
                              "properties": {
                                "flag": {
                                  "type": "string",
                                  "maxLength": 20
                                },
                                "name": {
                                  "type": "string",
                                  "maxLength": 200
                                },
                                "unit": {
                                  "type": "string",
                                  "maxLength": 40
                                },
                                "value": {
                                  "type": [
                                    "string",
                                    "number"
                                  ]
                                },
                                "refRange": {
                                  "type": "string",
                                  "maxLength": 80
                                },
                                "collectedAt": {
                                  "type": "string",
                                  "maxLength": 40
                                }
                              },
                              "additionalProperties": false
                            },
                            "maxItems": 100
                          }
                        },
                        "additionalProperties": false
                      },
                      "previous_case_notes": {
                        "type": "object",
                        "required": [
                          "notes"
                        ],
                        "properties": {
                          "notes": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "text"
                              ],
                              "properties": {
                                "date": {
                                  "type": "string"
                                },
                                "text": {
                                  "type": "string"
                                },
                                "title": {
                                  "type": "string"
                                },
                                "doctor": {
                                  "type": "string"
                                },
                                "department": {
                                  "type": "string"
                                }
                              }
                            }
                          }
                        }
                      },
                      "encounter_transcripts": {
                        "type": "object",
                        "required": [
                          "encounters"
                        ],
                        "properties": {
                          "encounters": {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "required": [
                                "seq",
                                "text"
                              ],
                              "properties": {
                                "seq": {
                                  "type": "integer",
                                  "minimum": 1
                                },
                                "text": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "label": {
                                  "type": "string"
                                },
                                "recordedAt": {
                                  "type": "string"
                                }
                              }
                            },
                            "minItems": 1
                          }
                        }
                      },
                      "transcript": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          }
                        ]
                      },
                      "work_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "case_note": {
                        "anyOf": [
                          {
                            "type": "string"
                          },
                          {
                            "type": "object"
                          },
                          {
                            "type": "array",
                            "items": {
                              "anyOf": [
                                {
                                  "type": "string"
                                },
                                {
                                  "type": "object"
                                }
                              ]
                            }
                          }
                        ]
                      },
                      "attachment": {
                        "anyOf": [
                          {
                            "type": "object",
                            "additionalProperties": false,
                            "properties": {
                              "mediaId": {
                                "type": "string",
                                "minLength": 1
                              },
                              "mime": {
                                "type": "string",
                                "minLength": 1
                              },
                              "name": {
                                "type": "string"
                              },
                              "size": {
                                "type": "integer",
                                "minimum": 0
                              }
                            },
                            "required": [
                              "mediaId",
                              "mime"
                            ]
                          },
                          {
                            "type": "array",
                            "items": {
                              "type": "object",
                              "additionalProperties": false,
                              "properties": {
                                "mediaId": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "mime": {
                                  "type": "string",
                                  "minLength": 1
                                },
                                "name": {
                                  "type": "string"
                                },
                                "size": {
                                  "type": "integer",
                                  "minimum": 0
                                }
                              },
                              "required": [
                                "mediaId",
                                "mime"
                              ]
                            }
                          }
                        ]
                      },
                      "context": {
                        "type": "object",
                        "required": [
                          "visit_type",
                          "current_department",
                          "language",
                          "safe_age",
                          "safe_dob",
                          "safe_gender",
                          "formatted_previous_visits",
                          "formatted_vitals"
                        ],
                        "properties": {
                          "language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`)."
                          },
                          "safe_age": {
                            "type": "string",
                            "description": "Patient age, or `Unknown`."
                          },
                          "safe_dob": {
                            "type": "string",
                            "description": "Patient date of birth, or `Unknown`."
                          },
                          "visit_type": {
                            "enum": [
                              "new-visit",
                              "revisit"
                            ],
                            "type": "string",
                            "description": "Whether this is a new / referral visit or a follow-up (revisit)."
                          },
                          "attachments": {
                            "type": "string",
                            "description": "Text extracted from the consultation attachments."
                          },
                          "safe_gender": {
                            "type": "string",
                            "description": "Patient gender, or `Unknown`."
                          },
                          "safe_vitals": {
                            "type": "string",
                            "description": "Recorded vitals, or `Not available` — the v1 name of `formatted_vitals`."
                          },
                          "ner_entities": {
                            "type": "string",
                            "description": "Medical entities extracted from the transcript, serialised; empty when none."
                          },
                          "language_name": {
                            "type": "string",
                            "description": "The consultation language by NAME (`English`, `Malayalam`)."
                          },
                          "dna_style_text": {
                            "type": "string",
                            "description": "The doctor's resolved DNA writing style."
                          },
                          "chief_complaint": {
                            "type": "string",
                            "description": "The presenting complaint, when the client supplies one."
                          },
                          "clinician_notes": {
                            "type": "string",
                            "description": "The clinician's own working notes for this consultation."
                          },
                          "formatted_vitals": {
                            "type": "string",
                            "description": "Recorded vitals as text, or `Not available`."
                          },
                          "pre_summary_text": {
                            "type": "string",
                            "description": "The pre-summary this generation builds on."
                          },
                          "doctor_highlights": {
                            "type": "string",
                            "description": "Passages the clinician highlighted during the consultation."
                          },
                          "current_department": {
                            "type": "string",
                            "description": "The consultation's department name; `General` when unknown."
                          },
                          "prior_visit_summary": {
                            "type": "string",
                            "description": "The carried summary of the patient's previous visit, bounded."
                          },
                          "conversation_language": {
                            "type": "string",
                            "description": "The consultation language code (`en`, `ml`) — the v1 name of `language`."
                          },
                          "formatted_test_results": {
                            "type": "string",
                            "description": "Test results as text; empty when none."
                          },
                          "dna_redaction_rules_text": {
                            "type": "string",
                            "description": "The doctor's DNA redaction/rewrite rules as a bullet list (`Never write …`, `Always write … as …`); empty when the redaction gate is off or none are authored."
                          },
                          "formatted_previous_visits": {
                            "type": "string",
                            "description": "Previous-visit summaries as text; empty when none."
                          },
                          "style_DNA_doctor_department_surgery": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgery slot when the template declares it."
                          },
                          "style_DNA_doctor_department_medicine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the medicine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dietetics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dietetics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_neurology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the neurology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_hematology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the hematology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_nephrology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the nephrology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_dermatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the dermatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_orthopedics": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the orthopedics slot when the template declares it."
                          },
                          "style_DNA_doctor_department_rheumatology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the rheumatology slot when the template declares it."
                          },
                          "style_DNA_doctor_department_breast_endocrine": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the breast endocrine slot when the template declares it."
                          },
                          "style_DNA_doctor_department_surgical_oncology": {
                            "type": "string",
                            "description": "The doctor's DNA writing style, substituted into the surgical oncology slot when the template declares it."
                          }
                        }
                      }
                    },
                    "required": [
                      "encounter"
                    ]
                  },
                  "followsLatest": true
                }
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [],
              "onError": "fail",
              "emitsTrajectory": true
            }
          ]
        },
        {
          "stageIndex": 1,
          "nodes": [
            {
              "nodeId": "n_scribe",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "fail",
                "agentRef": {
                  "slug": "uat-realtime-scribe",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "next",
                  "toPort": "after"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true
            },
            {
              "nodeId": "n_transcript",
              "type": "core.data",
              "activity": "interpreter.core_data",
              "config": {
                "mappings": [
                  {
                    "to": "text",
                    "from": "in.transcript.text"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_trigger.outputs.context"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 2,
          "nodes": [
            {
              "nodeId": "n_ner",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-medical-ner",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                }
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_scribe",
                  "fromPort": "transcript",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_transcript",
                  "fromPort": "text",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "bindings": {
                "text": {
                  "firstOf": [
                    "nodes.n_transcript.outputs.text",
                    "nodes.n_scribe.outputs.transcript"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 3,
          "nodes": [
            {
              "nodeId": "n_visit",
              "type": "core.condition",
              "activity": "interpreter.core_condition",
              "config": {
                "branches": [
                  {
                    "key": "new_visit",
                    "when": "trigger.context.visit_type == 'new-visit'",
                    "label": "New / referral visit"
                  },
                  {
                    "key": "revisit",
                    "when": "trigger.context.visit_type == 'revisit'",
                    "label": "Follow-up visit"
                  }
                ]
              },
              "timeoutSeconds": 30,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 4,
          "nodes": [
            {
              "nodeId": "n_summary_new",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-surg-summary-new-visit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_surg_new_visit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "else"
                },
                {
                  "fromNodeId": "n_visit",
                  "handle": "new_visit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            },
            {
              "nodeId": "n_summary_revisit",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "onError": "degrade",
                "agentRef": {
                  "slug": "uat-surg-summary-revisit",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "realtime",
                  "cadence": "perTurn"
                },
                "documentTemplateSlug": "uat_surg_revisit"
              },
              "timeoutSeconds": 300,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_trigger",
                  "fromPort": "out",
                  "toPort": "context"
                },
                {
                  "fromNodeId": "n_ner",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "degrade",
              "emitsTrajectory": true,
              "branchGuards": [
                {
                  "fromNodeId": "n_visit",
                  "handle": "revisit"
                }
              ],
              "bindings": {
                "context": {
                  "from": "nodes.n_trigger.outputs.context"
                },
                "message": {
                  "from": "nodes.n_ner.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 5,
          "nodes": [
            {
              "nodeId": "n_finalize",
              "type": "core.agent",
              "activity": "interpreter.core_agent",
              "config": {
                "dna": {
                  "enabled": true
                },
                "onError": "fail",
                "agentRef": {
                  "slug": "casenote-finalization",
                  "versionNumber": 1,
                  "versionPolicy": "follow-active"
                },
                "execution": {
                  "lane": "durable",
                  "cadence": "onEnd"
                },
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_summary_new",
                  "fromPort": "out",
                  "toPort": "in"
                },
                {
                  "fromNodeId": "n_summary_revisit",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "message": {
                  "firstOf": [
                    "nodes.n_summary_revisit.outputs.text",
                    "nodes.n_summary_new.outputs.text"
                  ]
                }
              }
            }
          ]
        },
        {
          "stageIndex": 6,
          "nodes": [
            {
              "nodeId": "n_review",
              "type": "core.humanReview",
              "activity": "interpreter.core_human_review",
              "config": {
                "allowEdit": true,
                "assignRole": "DOCTOR",
                "reviewType": "clinical_finalization",
                "instructions": "Review the finalized case note. Approve to sign it off, or edit it and approve; reject to discard this finalization.",
                "timeoutSeconds": 3600
              },
              "timeoutSeconds": 3600,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "out",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.text"
                }
              }
            }
          ]
        },
        {
          "stageIndex": 7,
          "nodes": [
            {
              "nodeId": "n_output",
              "type": "core.output",
              "activity": "interpreter.core_output",
              "config": {
                "protocols": [
                  "http",
                  "http-sse",
                  "socket"
                ],
                "outputSchema": {
                  "type": "object",
                  "required": [
                    "case_note"
                  ],
                  "properties": {
                    "case_note": {
                      "type": "string"
                    },
                    "redactions": {
                      "type": "array",
                      "items": {
                        "type": "object",
                        "required": [
                          "text",
                          "label"
                        ],
                        "properties": {
                          "text": {
                            "type": "string"
                          },
                          "label": {
                            "type": "string"
                          }
                        }
                      }
                    }
                  }
                },
                "onSchemaViolation": "fail"
              },
              "timeoutSeconds": 60,
              "retry": {
                "maximumAttempts": 1,
                "initialIntervalSeconds": 1,
                "backoffCoefficient": 2
              },
              "inputs": [
                {
                  "fromNodeId": "n_review",
                  "fromPort": "next",
                  "toPort": "after"
                },
                {
                  "fromNodeId": "n_finalize",
                  "fromPort": "data",
                  "toPort": "in"
                }
              ],
              "onError": "fail",
              "emitsTrajectory": true,
              "bindings": {
                "in": {
                  "from": "nodes.n_finalize.outputs.data"
                }
              }
            }
          ]
        }
      ],
      "gates": [],
      "policyBindings": {
        "guardrailProfile": "STANDARD",
        "redactionRuleSetId": null,
        "promptTemplateRefs": [
          {
            "nodeId": "n_summary_new",
            "templateId": "01a19883-6534-7c01-b3bd-431cce660ebd",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_summary_revisit",
            "templateId": "01a19883-662e-79c9-9e95-8c398d4e1d82",
            "versionNumber": 1,
            "policy": "pinned"
          },
          {
            "nodeId": "n_finalize",
            "templateId": "46c8d6d4-a5a5-8d89-8e14-93bcb05525e5",
            "versionNumber": 1,
            "policy": "pinned"
          }
        ],
        "documentTemplateRefs": [],
        "contextSchemaVersionId": "01a19880-ba72-74cb-8965-65e74b5440b3",
        "entitlementKeys": [],
        "contextSchemaRefs": [
          {
            "nodeId": "n_trigger",
            "schemaId": "01a19880-431c-7389-913f-d017f2c738e6",
            "versionNumber": 1,
            "versionId": "01a19880-ba72-74cb-8965-65e74b5440b3"
          }
        ]
      },
      "caps": {
        "maxTotalSeconds": 5400,
        "maxNodeSeconds": 3600,
        "maxAttempts": 5
      },
      "settings": {
        "connections": [
          "api",
          "sse",
          "socket"
        ],
        "sources": [
          "consultation"
        ]
      },
      "checksum": "c0fd32dff1e62f616770b899b811e73c7809676fed8daea78c9bda26dc44b639"
    }
  }
};
