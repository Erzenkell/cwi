import { Router } from 'express';
import { authenticate } from '../auth.js';
import { query } from '../db.js';
import {
  concatNameExpr,
  emptyIfMissing,
  firstColumn,
  getColumns,
  hasColumn,
  hasTable,
  moneyExpr,
  orderBy,
  percentExpr,
  rawExpr,
  textExpr,
  whereNotDeleted,
} from '../schema.js';

const router = Router();
router.use(authenticate);

function entityMeta(alias, columns, entityName) {
  if (!hasColumn(columns, 'id')) {
    return `
      NULL AS _id,
      '${entityName}' AS _entity
    `;
  }

  return `
    ${alias}.id AS _id,
    '${entityName}' AS _entity
  `;
}

function searchRows(term,sql){
  if(!term)return query(sql)
  return query(`SELECT * FROM (${sql.replace(/LIMIT 50\s*$/i,'')}) r
    WHERE EXISTS (SELECT FROM jsonb_each_text(to_jsonb(r)) f
      WHERE (left(f.key,1)<>'_' OR f.key IN ('_contacts','_id')) AND strpos(lower(f.value),lower($1))>0)
    LIMIT 50`,[term])
}
async function accountsView(term) {

  const missing = await emptyIfMissing('accounts');
  if (missing) return missing;

  const a = await getColumns('accounts');

  return searchRows(term,`
    SELECT
      ${entityMeta('a', a, 'accounts')},
      ${textExpr(
        'a',
        a,
        ['name', 'company', 'account_name', 'company_name']
      )} AS nom,

      ${textExpr(
        'a',
        a,
        ['category', 'sector', 'industry', 'account_type', 'type']
      )} AS categorie,

      ${textExpr(
        'a',
        a,
        ['email', 'email_address']
      )} AS email,

      ${textExpr(
        'a',
        a,
        ['phone', 'toll_free_phone', 'mobile', 'telephone']
      )} AS telephone,

      ${textExpr(
        'a',
        a,
        ['location', 'city', 'address', 'billing_address']
      )} AS localisation,
      ARRAY(SELECT concat_ws(' ',c.first_name,c.last_name) FROM account_contacts ac JOIN contacts c ON c.id=ac.contact_id WHERE ac.account_id=a.id AND ac.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY c.last_name) AS _contacts
    FROM accounts a

    ${whereNotDeleted('a', a)}

    ${orderBy('a', a)}

    LIMIT 50
  `);
}

async function contactsView(term) {
  const missing = await emptyIfMissing('contacts');
  if (missing) return missing;

  const c = await getColumns('contacts');
  const hasAccountContacts = await hasTable('account_contacts');
  const hasAccounts = await hasTable('accounts');
  const ac = hasAccountContacts ? await getColumns('account_contacts') : new Set();
  const a = hasAccounts ? await getColumns('accounts') : new Set();

  const canJoinAccount =
    hasAccountContacts &&
    hasAccounts &&
    hasColumn(c, 'id') &&
    hasColumn(ac, 'contact_id') &&
    hasColumn(ac, 'account_id') &&
    hasColumn(a, 'id');

  const joinSql = canJoinAccount
    ? `
      LEFT JOIN account_contacts ac
        ON ac.contact_id = c.id ${hasColumn(ac, 'deleted_at') ? 'AND ac.deleted_at IS NULL' : ''}
      LEFT JOIN accounts a
        ON a.id = ac.account_id ${hasColumn(a, 'deleted_at') ? 'AND a.deleted_at IS NULL' : ''}
    `
    : '';

  return searchRows(term,`
    SELECT
      ${entityMeta('c', c, 'contacts')},
      ${concatNameExpr('c', c)} AS nom,
      ${canJoinAccount ? textExpr('a', a, ['name', 'company', 'account_name']) : `'—'`} AS compte,
      ${textExpr('c', c, ['email', 'alt_email', 'email_address'])} AS email,
      ${textExpr('c', c, ['phone', 'mobile', 'alt_phone', 'telephone'])} AS telephone,
      ${textExpr('c', c, ['title', 'job_title', 'role', 'department', 'position'])} AS fonction,
      ${textExpr('c', c, ['location', 'city', 'address'])} AS localisation
    FROM contacts c
    ${joinSql}
    ${whereNotDeleted('c', c)}
    ${orderBy('c', c)}
    LIMIT 50
  `);
}

async function opportunitiesView(term) {
  const tableExists = await hasTable('opportunities');

  if (!tableExists) {
    return { rows: [] };
  }

  const o = await getColumns('opportunities');

  const hasAccountOpportunities =
    await hasTable('account_opportunities');

  const hasAccounts =
    await hasTable('accounts');

  const ao = hasAccountOpportunities
    ? await getColumns('account_opportunities')
    : new Set();

  const a = hasAccounts
    ? await getColumns('accounts')
    : new Set();

  const canJoinAccount =
    hasAccountOpportunities &&
    hasAccounts &&
    hasColumn(o, 'id') &&
    hasColumn(ao, 'opportunity_id') &&
    hasColumn(ao, 'account_id') &&
    hasColumn(a, 'id');

  const stageColumn = firstColumn(o, [
    'stage',
    'status',
    'state',
  ]);

  const deliveryDateColumn = firstColumn(o, [
    'out_date',
    'delivery_date',
    'delivered_at',
    'date_livraison',
    'due_date',
  ]);

  const languageColumn = firstColumn(o, [
    'language_pair',
    'languages',
    'language',
  ]);

  const stageColumnExpr = stageColumn
    ? `'${stageColumn}'::text AS _stage_column`
    : `NULL::text AS _stage_column`;

  const deliveryDateExpr = deliveryDateColumn
    ? `o.${deliveryDateColumn} AS _delivery_date`
    : `NULL AS _delivery_date`;

  const createdDateExpr = hasColumn(o, 'created_at')
    ? 'o.created_at AS _created_at'
    : 'NULL AS _created_at';

  /*
   * Marge :
   *
   * prix vendu = unit_price
   * coût sous-traitant = subcontract_unit_price
   *
   * marge % =
   * ((prix vendu - coût) / prix vendu) * 100
   */
  const sellingPriceColumn = firstColumn(o, ['unit_price']);
  const subcontractPriceColumn = firstColumn(o, [
    'subcontractant_unit_price',
    'subcontract_unit_price',
  ]);

  const marginExpr = "ROUND(100*(o.amount::numeric-COALESCE(o.subcontractant_total::numeric,0))/NULLIF(o.amount::numeric,0),2)";

  const accountExpr = canJoinAccount
    ? textExpr('a', a, [
        'name',
        'company',
        'account_name',
      ])
    : `'—'`;

  const joinSql = canJoinAccount
    ? `
      LEFT JOIN account_opportunities ao
        ON ao.opportunity_id = o.id
        ${
          hasColumn(ao, 'deleted_at')
            ? 'AND ao.deleted_at IS NULL'
            : ''
        }

      LEFT JOIN accounts a
        ON a.id = ao.account_id
        ${
          hasColumn(a, 'deleted_at')
            ? 'AND a.deleted_at IS NULL'
            : ''
        }
    `
    : '';

  const languageExpr = languageColumn
    ? `COALESCE(NULLIF(o.${languageColumn}::text, ''), '—')`
    : (
        hasColumn(o, 'source_language') &&
        hasColumn(o, 'target_language')
      )
        ? `
          CONCAT(
            COALESCE(o.source_language::text, ''),
            ' > ',
            COALESCE(o.target_language::text, '')
          )
        `
        : `'—'`;

  const campaignIdExpr = hasColumn(o, 'campaign_id')
    ? 'o.campaign_id'
    : 'NULL';

  const sql = `
    SELECT
      ${entityMeta('o', o, 'opportunities')},

      ${stageColumnExpr},
      ${deliveryDateExpr},
      ${createdDateExpr},

      o.id AS id_opportunite,

      ${campaignIdExpr} AS campaign_id,

      ${textExpr(
        'o',
        o,
        ['name', 'label', 'title', 'subject']
      )} AS opportunite,

      ${accountExpr} AS compte,

      ${moneyExpr(
        'o',
        o,
        ['amount', 'value', 'value_eur', 'revenue', 'budget']
      )} AS montant,

      ${textExpr(
        'o',
        o,
        ['stage', 'status', 'state']
      )} AS etape,

      ${marginExpr} AS marge,

      ${languageExpr} AS langues,

      ${textExpr(
        'o',
        o,
        ['task_type', 'service_type', 'type', 'category']
      )} AS prestation

    FROM opportunities o

    ${joinSql}

    ${whereNotDeleted('o', o)}

    ${orderBy('o', o)}

    LIMIT 50
  `;

  return searchRows(term,sql);
}

async function suppliersView(term) {
  const tableName = (await hasTable('suppliers'))
    ? 'suppliers'
    : (await hasTable('subcontractors'))
      ? 'subcontractors'
      : null;

  if (!tableName) return { rows: [] };

  const s = await getColumns(tableName);

  return searchRows(term,`
    SELECT
      ${entityMeta('s', s, tableName)},
      ${concatNameExpr('s', s)} AS nom,
      ${textExpr('s', s, ['company', 'company_name', 'name', 'business_name'])} AS societe,
      ${textExpr('s', s, ['email', 'alt_email', 'email_address'])} AS email,
      ${textExpr('s', s, ['phone', 'alt_phone', 'mobile', 'telephone'])} AS telephone,
      ${textExpr('s', s, ['location', 'city', 'address', 'country'])} AS localisation,
      ${textExpr('s', s, ['speciality', 'specialty', 'skills', 'service_type'])} AS specialite
    FROM ${tableName} s
    ${whereNotDeleted('s', s)}
    ${orderBy('s', s)}
    LIMIT 50
  `);
}

async function leadsView(term) {
  const tableExists = await hasTable('leads');
  if (!tableExists) return { rows: [] };

  const l = await getColumns('leads');

  const whereSql = hasColumn(l, 'deleted_at')
    ? 'WHERE l.deleted_at IS NULL'
    : '';

  const noteExpr = hasColumn(l, 'rating')
    ? 'l.rating'
    : hasColumn(l, 'score')
      ? 'l.score'
      : '0';

  const firstNameExpr = hasColumn(l, 'first_name') ? "COALESCE(l.first_name, '')" : "''";
  const lastNameExpr = hasColumn(l, 'last_name') ? "COALESCE(l.last_name, '')" : "''";
  const companyExpr = hasColumn(l, 'company') ? "COALESCE(NULLIF(l.company::text, ''), '—')" : "'—'";
  const statusExpr = hasColumn(l, 'status') ? "COALESCE(NULLIF(l.status::text, ''), 'En attente')" : "'En attente'";
  const sourceExpr = hasColumn(l, 'source') ? "COALESCE(NULLIF(l.source::text, ''), '—')" : "'—'";
  const emailExpr = hasColumn(l, 'email') ? "COALESCE(NULLIF(l.email::text, ''), '—')" : "'—'";
  const phoneExpr = hasColumn(l, 'phone') ? "COALESCE(NULLIF(l.phone::text, ''), '—')" : "'—'";

  const result = await searchRows(term,`
    SELECT
      l.id AS _id,
      'leads' AS _entity,
      COALESCE(
        NULLIF(TRIM(CONCAT(${firstNameExpr}, ' ', ${lastNameExpr})), ''),
        ${companyExpr},
        '—'
      ) AS nom,
      ${companyExpr} AS societe,
      ${statusExpr} AS statut,
      ${sourceExpr} AS source,
      ${emailExpr} AS email,
      ${phoneExpr} AS telephone,
      ${noteExpr} AS note
    FROM leads l
    ${whereSql}
    ORDER BY l.id DESC
    LIMIT 50
  `);

  return result;
}

async function invoicesView(term) {
  const tableName = (await hasTable('abstract_invoices'))
    ? 'abstract_invoices'
    : (await hasTable('invoices'))
      ? 'invoices'
      : null;

  if (!tableName) return { rows: [] };

  const ai = await getColumns(tableName);
  const hasAccounts = await hasTable('accounts');
  const a = hasAccounts ? await getColumns('accounts') : new Set();
  const accountIdColumn = firstColumn(ai, ['account_id', 'customer_id', 'client_id']);
  const canJoinAccount = hasAccounts && accountIdColumn && hasColumn(a, 'id');

  const invoiceYear = firstColumn(ai, ['invoice_year', 'year']);
  const invoiceNumber = firstColumn(ai, ['invoice_number', 'number', 'reference']);
  const statusColumn = firstColumn(ai, ['status', 'state']);
  const sentDateColumn = firstColumn(ai, ['sent_date', 'sent_at', 'issue_date', 'created_at']);
  const paymentDateColumn = firstColumn(ai, ['payment_date', 'paid_at']);
  const paidColumn = firstColumn(ai, ['paid', 'is_paid']);

  const referenceExpr =
    invoiceYear && invoiceNumber
      ? `CASE WHEN ai.${invoiceNumber}::text ~ '^[0-9]{4}-[0-9]+$' THEN ai.${invoiceNumber}::text ELSE CONCAT(COALESCE(ai.${invoiceYear}::text, '—'), '-', COALESCE(ai.${invoiceNumber}::text, ai.id::text)) END`
      : textExpr('ai', ai, ['invoice_number', 'number', 'reference', 'id']);

  const statusExpr = paidColumn
    ? `CASE
         WHEN ai.${paidColumn} IS TRUE THEN 'Payée'
         ELSE ${statusColumn ? `COALESCE(NULLIF(ai.${statusColumn}::text, ''), 'En attente')` : `'En attente'`}
       END`
    : textExpr('ai', ai, ['status', 'state'], 'En attente');

  const directClientExpr = textExpr('ai', ai, ['account_name', 'customer_name', 'client', 'client_name']);
  const clientExpr = directClientExpr !== `'—'`
    ? directClientExpr
    : canJoinAccount
      ? textExpr('a', a, ['name', 'company', 'account_name'])
      : `'—'`;

  return searchRows(term,`
    SELECT
      ${entityMeta('ai', ai, tableName)},
      ${statusColumn ? `'${statusColumn}'` : 'NULL'} AS _status_column,
      ${sentDateColumn ? `'${sentDateColumn}'` : 'NULL'} AS _date_envoi_column,
      ${paymentDateColumn ? `'${paymentDateColumn}'` : 'NULL'} AS _date_paiement_column,
      ${paidColumn ? `'${paidColumn}'` : 'NULL'} AS _paid_column,

      ai.created_at AS _created_at,ai.purchase_order AS _purchase_order,ai.crm_lines AS _lines,ai.locale AS _locale,ai.vat AS _vat,ai.type AS _type,
      CASE WHEN ai.type = 'CreditNote' THEN
        CONCAT('AV-', ai.invoice_year, '-', LPAD(ai.invoice_number::text, GREATEST(3, LENGTH(ai.invoice_number::text)), '0'))
      ELSE ${referenceExpr} END AS reference,
      ${clientExpr} AS client,
      ${moneyExpr('ai', ai, ['amount', 'total_ttc', 'total', 'total_amount'])} AS montant,
      ${percentExpr('ai', ai, ['vat', 'vat_rate', 'tax_rate'])} AS tva,
      ${statusExpr} AS statut,
      ${textExpr('ai', ai, ['sent_date', 'sent_at', 'issue_date', 'created_at'])} AS date_envoi,
      ${textExpr('ai', ai, ['payment_date', 'paid_at'])} AS date_paiement
    FROM ${tableName} ai
    ${canJoinAccount ? `LEFT JOIN accounts a ON a.id = ai.${accountIdColumn}` : ''}
    ${whereNotDeleted('ai', ai)}
    ${orderBy('ai', ai)}
    LIMIT 50
  `);
}

router.get('/', async (req, res) => {
  try {
    const allowedTabs = await getAllowedTabs(req.user);
    const term=String(req.query.q||'').trim().slice(0,120)

    const payload = {
      accounts: [],
      contacts: [],
      opportunities: [],
      subcontractors: [],
      leads: [],
      invoices: [],
    };

    const tasks = [];

    if (allowedTabs.includes('COMPTES')) {
      tasks.push(accountsView(term).then((r) => { payload.accounts = r.rows; }));
    }

    if (allowedTabs.includes('CONTACTS')) {
      tasks.push(contactsView(term).then((r) => { payload.contacts = r.rows; }));
    }

    if (allowedTabs.includes('OPPORTUNITÉS')) {
      tasks.push(opportunitiesView(term).then((r) => { payload.opportunities = r.rows; }));
    }

    if (allowedTabs.includes('SOUS-TRAITANT')) {
      tasks.push(suppliersView(term).then((r) => { payload.subcontractors = r.rows; }));
    }

    if (allowedTabs.includes('PISTES')) {
      tasks.push(leadsView(term).then((r) => { payload.leads = r.rows; }));
    }

    if (allowedTabs.includes('FACTURES')) {
      tasks.push(invoicesView(term).then((r) => { payload.invoices = r.rows; }));
    }

    await Promise.all(tasks);

    res.json(payload);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: err.message });
  }
});

export default router;

async function getAllowedTabs(user) {
  if (user.role === 'admin') {
    return [
      'COMPTES',
      'CONTACTS',
      'OPPORTUNITÉS',
      'SOUS-TRAITANT',
      'PISTES',
      'FACTURES',
      'SYNTHÈSE',
      'MEILLEURS CLIENTS',
      'ADMINISTRATION',
    ];
  }

  const result = await query(
    `
    SELECT tab_key
    FROM crm_app_user_tab_permissions
    WHERE user_id = $1
      AND can_access = true
    `,
    [user.sub]
  );

  return result.rows.map((row) => row.tab_key);
}
