
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "companies": {
                  Row: {
                    "created_at": string,"id": string,"name": string,"slug": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"name": string,"slug": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"name"?: string,"slug"?: string
                  }
                  Relationships: [
                    
                  ]
                },"demo_runs": {
                  Row: {
                    "at": string,"duration_ms": number,"id": number,"input": string,"output": string,"result": string,"skill": string
                  }
                  ComputedFields: never
                  Insert: {
                    "at"?: string,"duration_ms": number,"id"?: never,"input": string,"output": string,"result": string,"skill": string
                  }
                  Update: {
                    "at"?: string,"duration_ms"?: number,"id"?: never,"input"?: string,"output"?: string,"result"?: string,"skill"?: string
                  }
                  Relationships: [
                    
                  ]
                },"deposits": {
                  Row: {
                    "amount_minor": number,"company_id": string,"created_at": string,"currency": string,"fee_minor": number,"id": string,"job_id": string,"paid_at": string | null,"paid_out_at": string | null,"payout_epoch": number,"refunded_at": string | null,"released_at": string | null,"released_by": string | null,"requested_by": string,"returned_at": string | null,"status": Database["public"]['Enums']["deposit_status"],"stripe_account_id": string,"stripe_checkout_session_id": string | null,"stripe_payment_intent_id": string | null,"stripe_payout_id": string | null,"subcontractor_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_minor": number,"company_id": string,"created_at"?: string,"currency": string,"fee_minor": number,"id"?: string,"job_id": string,"paid_at"?: string | null,"paid_out_at"?: string | null,"payout_epoch"?: number,"refunded_at"?: string | null,"released_at"?: string | null,"released_by"?: string | null,"requested_by": string,"returned_at"?: string | null,"status"?: Database["public"]['Enums']["deposit_status"],"stripe_account_id": string,"stripe_checkout_session_id"?: string | null,"stripe_payment_intent_id"?: string | null,"stripe_payout_id"?: string | null,"subcontractor_id": string,"updated_at"?: string
                  }
                  Update: {
                    "amount_minor"?: number,"company_id"?: string,"created_at"?: string,"currency"?: string,"fee_minor"?: number,"id"?: string,"job_id"?: string,"paid_at"?: string | null,"paid_out_at"?: string | null,"payout_epoch"?: number,"refunded_at"?: string | null,"released_at"?: string | null,"released_by"?: string | null,"requested_by"?: string,"returned_at"?: string | null,"status"?: Database["public"]['Enums']["deposit_status"],"stripe_account_id"?: string,"stripe_checkout_session_id"?: string | null,"stripe_payment_intent_id"?: string | null,"stripe_payout_id"?: string | null,"subcontractor_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "deposits_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "deposits_company_id_job_id_fkey"
      columns: ["company_id","job_id"]
isOneToOne: false
      referencedRelation: "jobs"
      referencedColumns: ["company_id","id"]
    },{
      foreignKeyName: "deposits_company_id_subcontractor_id_fkey"
      columns: ["company_id","subcontractor_id"]
isOneToOne: false
      referencedRelation: "subcontractors"
      referencedColumns: ["company_id","id"]
    }
                  ]
                },"inbound_events": {
                  Row: {
                    "company_id": string,"id": string,"inquiry_id": string | null,"received_at": string,"source": string,"summary": NonNullable<Json>,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"id": string,"inquiry_id"?: string | null,"received_at"?: string,"source": string,"summary": NonNullable<Json>,"type": string
                  }
                  Update: {
                    "company_id"?: string,"id"?: string,"inquiry_id"?: string | null,"received_at"?: string,"source"?: string,"summary"?: NonNullable<Json>,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inbound_events_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inbound_events_company_id_inquiry_id_fkey"
      columns: ["company_id","inquiry_id"]
isOneToOne: false
      referencedRelation: "inquiries"
      referencedColumns: ["company_id","id"]
    }
                  ]
                },"inquiries": {
                  Row: {
                    "company_id": string,"created_at": string,"customer_email": string | null,"customer_name": string,"customer_phone": string | null,"id": string,"message": string,"service_type": Database["public"]['Enums']["service_type"],"source": Database["public"]['Enums']["inquiry_source"],"status": Database["public"]['Enums']["inquiry_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"customer_email"?: string | null,"customer_name": string,"customer_phone"?: string | null,"id"?: string,"message": string,"service_type": Database["public"]['Enums']["service_type"],"source": Database["public"]['Enums']["inquiry_source"],"status"?: Database["public"]['Enums']["inquiry_status"],"updated_at"?: string
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"customer_email"?: string | null,"customer_name"?: string,"customer_phone"?: string | null,"id"?: string,"message"?: string,"service_type"?: Database["public"]['Enums']["service_type"],"source"?: Database["public"]['Enums']["inquiry_source"],"status"?: Database["public"]['Enums']["inquiry_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inquiries_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"job_files": {
                  Row: {
                    "company_id": string,"content_type": string,"created_at": string,"id": string,"job_id": string,"object_path": string,"original_name": string,"size_bytes": number,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"content_type": string,"created_at"?: string,"id"?: string,"job_id": string,"object_path": string,"original_name": string,"size_bytes": number,"uploaded_by": string
                  }
                  Update: {
                    "company_id"?: string,"content_type"?: string,"created_at"?: string,"id"?: string,"job_id"?: string,"object_path"?: string,"original_name"?: string,"size_bytes"?: number,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_files_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "job_files_company_id_job_id_fkey"
      columns: ["company_id","job_id"]
isOneToOne: false
      referencedRelation: "jobs"
      referencedColumns: ["company_id","id"]
    }
                  ]
                },"jobs": {
                  Row: {
                    "address": string,"assigned_to": string | null,"company_id": string,"created_at": string,"id": string,"inquiry_id": string | null,"notes": string,"scheduled_for": string | null,"service_type": Database["public"]['Enums']["service_type"],"status": Database["public"]['Enums']["job_status"],"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address": string,"assigned_to"?: string | null,"company_id": string,"created_at"?: string,"id"?: string,"inquiry_id"?: string | null,"notes"?: string,"scheduled_for"?: string | null,"service_type": Database["public"]['Enums']["service_type"],"status"?: Database["public"]['Enums']["job_status"],"title": string,"updated_at"?: string
                  }
                  Update: {
                    "address"?: string,"assigned_to"?: string | null,"company_id"?: string,"created_at"?: string,"id"?: string,"inquiry_id"?: string | null,"notes"?: string,"scheduled_for"?: string | null,"service_type"?: Database["public"]['Enums']["service_type"],"status"?: Database["public"]['Enums']["job_status"],"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "jobs_company_id_assigned_to_fkey"
      columns: ["company_id","assigned_to"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["company_id","user_id"]
    },{
      foreignKeyName: "jobs_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "jobs_company_id_inquiry_id_fkey"
      columns: ["company_id","inquiry_id"]
isOneToOne: false
      referencedRelation: "inquiries"
      referencedColumns: ["company_id","id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "company_id": string,"created_at": string,"display_name": string,"role": Database["public"]['Enums']["member_role"],"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"display_name": string,"role": Database["public"]['Enums']["member_role"],"user_id": string
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"display_name"?: string,"role"?: Database["public"]['Enums']["member_role"],"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"outbound_events": {
                  Row: {
                    "attempts": number,"claimed_at": string | null,"company_id": string,"created_at": string,"delivered_at": string | null,"id": string,"last_error": string | null,"payload": NonNullable<Json>,"status": string,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"claimed_at"?: string | null,"company_id": string,"created_at"?: string,"delivered_at"?: string | null,"id"?: string,"last_error"?: string | null,"payload": NonNullable<Json>,"status"?: string,"type": string
                  }
                  Update: {
                    "attempts"?: number,"claimed_at"?: string | null,"company_id"?: string,"created_at"?: string,"delivered_at"?: string | null,"id"?: string,"last_error"?: string | null,"payload"?: NonNullable<Json>,"status"?: string,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "outbound_events_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"outbox": {
                  Row: {
                    "body": string,"company_id": string,"created_at": string,"draft_id": string,"id": string,"status": string,"to_email": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"company_id": string,"created_at"?: string,"draft_id": string,"id"?: string,"status"?: string,"to_email": string
                  }
                  Update: {
                    "body"?: string,"company_id"?: string,"created_at"?: string,"draft_id"?: string,"id"?: string,"status"?: string,"to_email"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "outbox_company_id_draft_id_fkey"
      columns: ["company_id","draft_id"]
isOneToOne: false
      referencedRelation: "reply_drafts"
      referencedColumns: ["company_id","id"]
    },{
      foreignKeyName: "outbox_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                },"reply_drafts": {
                  Row: {
                    "body": string,"company_id": string,"created_at": string,"decided_at": string | null,"decided_by": string | null,"decision_note": string | null,"external_id": string | null,"final_body": string | null,"id": string,"inquiry_id": string,"origin": Database["public"]['Enums']["draft_origin"],"status": Database["public"]['Enums']["draft_status"]
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"company_id": string,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"external_id"?: string | null,"final_body"?: string | null,"id"?: string,"inquiry_id": string,"origin": Database["public"]['Enums']["draft_origin"],"status"?: Database["public"]['Enums']["draft_status"]
                  }
                  Update: {
                    "body"?: string,"company_id"?: string,"created_at"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"external_id"?: string | null,"final_body"?: string | null,"id"?: string,"inquiry_id"?: string,"origin"?: Database["public"]['Enums']["draft_origin"],"status"?: Database["public"]['Enums']["draft_status"]
                  }
                  Relationships: [
                    {
      foreignKeyName: "reply_drafts_company_id_decided_by_fkey"
      columns: ["company_id","decided_by"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["company_id","user_id"]
    },{
      foreignKeyName: "reply_drafts_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reply_drafts_company_id_inquiry_id_fkey"
      columns: ["company_id","inquiry_id"]
isOneToOne: false
      referencedRelation: "inquiries"
      referencedColumns: ["company_id","id"]
    }
                  ]
                },"stripe_events": {
                  Row: {
                    "account": string | null,"amount": number | null,"currency": string | null,"deposit_id": string | null,"id": string,"object_id": string | null,"outcome": string,"received_at": string,"refunded_payment_intent_id": string | null,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account"?: string | null,"amount"?: number | null,"currency"?: string | null,"deposit_id"?: string | null,"id": string,"object_id"?: string | null,"outcome": string,"received_at"?: string,"refunded_payment_intent_id"?: string | null,"type": string
                  }
                  Update: {
                    "account"?: string | null,"amount"?: number | null,"currency"?: string | null,"deposit_id"?: string | null,"id"?: string,"object_id"?: string | null,"outcome"?: string,"received_at"?: string,"refunded_payment_intent_id"?: string | null,"type"?: string
                  }
                  Relationships: [
                    
                  ]
                },"subcontractors": {
                  Row: {
                    "company_id": string,"created_at": string,"email": string | null,"id": string,"name": string,"service_type": Database["public"]['Enums']["service_type"],"stripe_account_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "company_id": string,"created_at"?: string,"email"?: string | null,"id"?: string,"name": string,"service_type": Database["public"]['Enums']["service_type"],"stripe_account_id"?: string | null
                  }
                  Update: {
                    "company_id"?: string,"created_at"?: string,"email"?: string | null,"id"?: string,"name"?: string,"service_type"?: Database["public"]['Enums']["service_type"],"stripe_account_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "subcontractors_company_id_fkey"
      columns: ["company_id"]
isOneToOne: false
      referencedRelation: "companies"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "apply_stripe_event":
{ Args: { "p_account": string,"p_event_id": string,"p_livemode": boolean,"p_object": Json,"p_type": string }; Returns: string
                           },
"claim_outbound_events":
{ Args: { "p_limit"?: number }; Returns: {
              "attempts": number,
"claimed_at": string | null,
"company_id": string,
"created_at": string,
"delivered_at": string | null,
"id": string,
"last_error": string | null,
"payload": NonNullable<Json>,
"status": string,
"type": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "outbound_events"
        isOneToOne: false
        isSetofReturn: true
      } },
"create_job_from_inquiry":
{ Args: { "p_address": string,"p_inquiry_id": string,"p_scheduled_for"?: string,"p_title": string }; Returns: string
                           },
"decide_reply_draft":
{ Args: { "p_decision": Database["public"]['Enums']["draft_status"],"p_decision_note"?: string,"p_draft_id": string,"p_expected_to_email"?: string,"p_final_body"?: string }; Returns: Database["public"]['Enums']["draft_status"]
                           },
"demo_runs_for":
{ Args: { "p_skill": string }; Returns: {
              "at": string,"duration_ms": number,"input": string,"output": string,"result": string
            }[]
                           },
"expire_deposit":
{ Args: { "p_deposit_id": string }; Returns: boolean
                           },
"finish_outbound_event":
{ Args: { "p_delivered": boolean,"p_error"?: string,"p_id": string }; Returns: boolean
                           },
"ingest_inquiry_event":
{ Args: { "p_company_slug": string,"p_duration_ms"?: number,"p_event_id": string,"p_inquiry": Json,"p_source": string,"p_summary": Json,"p_type": string }; Returns: {
              "duplicate": boolean,"inquiry_id": string
            }[]
                           },
"job_file_orphans":
{ Args: Record<PropertyKey, never>; Returns: string[]
                           },
"release_deposit":
{ Args: { "p_deposit_id": string }; Returns: number
                           },
"request_deposit":
{ Args: { "p_amount_minor": number,"p_job_id": string,"p_subcontractor_id": string }; Returns: string
                           },
"reset_demo":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"run_isolation_check":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"set_subcontractor_account":
{ Args: { "p_stripe_account_id": string,"p_subcontractor_id": string }; Returns: boolean
                           }
          }
          Enums: {
            "deposit_status": "pending"|"paid"|"released"|"paid_out"|"expired"|"failed"|"refunded"|"paid_late","draft_origin": "fixture"|"ai_desk","draft_status": "pending"|"approved"|"rejected","inquiry_source": "form"|"email"|"voice"|"phone","inquiry_status": "new"|"in_review"|"converted"|"closed","job_status": "scheduled"|"assigned"|"in_progress"|"done"|"cancelled","member_role": "admin"|"manager"|"dispatcher"|"technician","service_type": "plumbing"|"electrical"|"cleaning"|"appliance_repair"|"other"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            "deposit_status": ["pending", "paid", "released", "paid_out", "expired", "failed", "refunded", "paid_late"],"draft_origin": ["fixture", "ai_desk"],"draft_status": ["pending", "approved", "rejected"],"inquiry_source": ["form", "email", "voice", "phone"],"inquiry_status": ["new", "in_review", "converted", "closed"],"job_status": ["scheduled", "assigned", "in_progress", "done", "cancelled"],"member_role": ["admin", "manager", "dispatcher", "technician"],"service_type": ["plumbing", "electrical", "cleaning", "appliance_repair", "other"]
          }
        }
} as const
