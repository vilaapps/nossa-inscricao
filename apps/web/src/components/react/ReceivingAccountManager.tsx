import React, { useState } from 'react';

export interface ReceivingAccountTenantInfo {
  id: string;
  name: string;
  commissionRate: number;
  asaasAccountId: string | null;
  asaasWalletId: string | null;
  asaasAccountMode: string;
  asaasAccountStatus: string;
  asaasCommercialInfoStatus: string | null;
  asaasDocumentationStatus: string | null;
  asaasBankAccountStatus: string | null;
  asaasCommercialInfoExpiring: boolean;
  asaasCommercialInfoExpired: boolean;
  asaasCpfCnpj: string | null;
  asaasEmail: string | null;
  asaasAccountNumber: {
    agency?: string;
    account?: string;
    accountDigit?: string;
  } | null;
  asaasActivationResentAt: string | null;
}

interface Props {
  tenant: ReceivingAccountTenantInfo;
  defaultEmail: string;
  defaultCpfCnpj?: string;
}

const STATUS_META: Record<
  string,
  { label: string; classes: string; description: string }
> = {
  NOT_CONFIGURED: {
    label: 'NÃO CONFIGURADA',
    classes: 'bg-zinc-500/10 border-zinc-500/30 text-ink-muted',
    description:
      'Configure sua subconta Asaas ou vincule um Wallet ID existente para publicar eventos pagos com repasse automático.',
  },
  PENDING: {
    label: 'AGUARDANDO ATIVAÇÃO NO ASAAS',
    classes:
      'bg-amber-500/10 border-amber-500/40 text-amber-600 dark:text-amber-400',
    description:
      'Sua subconta foi criada! Acesse o e-mail enviado pelo Asaas para definir sua senha, enviar documentos/selfie e cadastrar sua conta bancária.',
  },
  AWAITING_APPROVAL: {
    label: 'EM ANÁLISE',
    classes: 'bg-blue-500/10 border-blue-500/40 text-blue-600 dark:text-blue-400',
    description:
      'Sua conta de recebimento está aguardando validação cadastral ou confirmação do administrador da plataforma.',
  },
  APPROVED: {
    label: 'APROVADA // SPLIT ATIVO',
    classes:
      'bg-emerald-500/10 border-emerald-500/40 text-emerald-600 dark:text-emerald-400',
    description:
      'Conta ativa! Todos os pagamentos confirmados nos seus eventos serão divididos automaticamente via Split direto para sua conta Asaas.',
  },
  REJECTED: {
    label: 'PENDÊNCIA / REPROVADA',
    classes: 'bg-red-500/10 border-red-500/40 text-red-600 dark:text-red-400',
    description:
      'Houve uma reprovação na análise cadastral/documental ou no Wallet ID informado. Regularize para liberar eventos pagos.',
  },
};

function kycPillClass(status: string | null): string {
  if (status === 'APPROVED') {
    return 'bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400';
  }
  if (status === 'REJECTED') {
    return 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400';
  }
  if (status === 'AWAITING_APPROVAL') {
    return 'bg-blue-500/10 border-blue-500/30 text-blue-600 dark:text-blue-400';
  }
  return 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400';
}

export default function ReceivingAccountManager({
  tenant,
  defaultEmail,
  defaultCpfCnpj = '',
}: Props) {
  const [activeTab, setActiveTab] = useState<'SUBACCOUNT' | 'EXTERNAL_WALLET'>(
    'SUBACCOUNT',
  );
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [copiedWallet, setCopiedWallet] = useState(false);

  // Campos de criação de Subconta Não-BaaS
  const [name, setName] = useState(tenant.name || '');
  const [email, setEmail] = useState(tenant.asaasEmail || defaultEmail || '');
  const [cpfCnpj, setCpfCnpj] = useState(
    tenant.asaasCpfCnpj || defaultCpfCnpj || '',
  );
  const [birthDate, setBirthDate] = useState('');
  const [companyType, setCompanyType] = useState('LIMITED');
  const [taxRegime, setTaxRegime] = useState('NATIONAL_SIMPLE');
  const [mobilePhone, setMobilePhone] = useState('');
  const [phone, setPhone] = useState('');
  const [incomeValue, setIncomeValue] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [address, setAddress] = useState('');
  const [addressNumber, setAddressNumber] = useState('');
  const [complement, setComplement] = useState('');
  const [province, setProvince] = useState('');
  const [site, setSite] = useState('');

  // Campo de vínculo de Wallet ID existente
  const [externalWalletId, setExternalWalletId] = useState(
    tenant.asaasAccountMode === 'EXTERNAL_WALLET'
      ? tenant.asaasWalletId || ''
      : '',
  );

  const cleanDocDigits = cpfCnpj.replace(/\D/g, '');
  const isPj = cleanDocDigits.length > 11;

  const statusMeta =
    STATUS_META[tenant.asaasAccountStatus] || STATUS_META.NOT_CONFIGURED;

  const canConfigure =
    tenant.asaasAccountStatus === 'NOT_CONFIGURED' ||
    (tenant.asaasAccountMode === 'EXTERNAL_WALLET' &&
      tenant.asaasAccountStatus === 'REJECTED');

  async function handleCopyWallet() {
    if (!tenant.asaasWalletId) return;
    try {
      await navigator.clipboard.writeText(tenant.asaasWalletId);
      setCopiedWallet(true);
      setTimeout(() => setCopiedWallet(false), 2000);
    } catch {
      // ignora indisponibilidade de clipboard
    }
  }

  async function handleCreateSubaccount(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage('');
    setSuccessMessage('');

    try {
      const payload: Record<string, unknown> = {
        name,
        email,
        cpfCnpj,
        mobilePhone,
        phone: phone || undefined,
        incomeValue: Number(incomeValue),
        postalCode,
        address,
        addressNumber,
        complement: complement || undefined,
        province,
        site: site || undefined,
      };

      if (isPj) {
        payload.companyType = companyType;
        if (taxRegime) payload.taxRegime = taxRegime;
      } else {
        payload.birthDate = birthDate;
      }

      const res = await fetch('/api/organizador/conta-recebimento/subconta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Erro ao criar subconta Asaas.');
      }

      setSuccessMessage(
        data.message || 'Subconta criada com sucesso! Atualizando...',
      );
      setTimeout(() => window.location.reload(), 1400);
    } catch (err: any) {
      setErrorMessage(err.message || 'Falha ao criar subconta.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLinkExternalWallet(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setErrorMessage('');
    setSuccessMessage('');

    try {
      const res = await fetch(
        '/api/organizador/conta-recebimento/vincular-wallet',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ walletId: externalWalletId }),
        },
      );

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || 'Erro ao vincular Wallet ID.');
      }

      setSuccessMessage(
        data.message || 'Wallet ID enviado para aprovação! Atualizando...',
      );
      setTimeout(() => window.location.reload(), 1400);
    } catch (err: any) {
      setErrorMessage(err.message || 'Falha ao vincular Wallet ID.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResendActivation() {
    setResending(true);
    setErrorMessage('');
    setSuccessMessage('');
    try {
      const res = await fetch(
        '/api/organizador/conta-recebimento/reenviar-ativacao',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          data.message || 'Não foi possível reenviar o link de ativação.',
        );
      }
      setSuccessMessage(data.message || 'Link de ativação reenviado!');
      setTimeout(() => window.location.reload(), 1400);
    } catch (err: any) {
      setErrorMessage(err.message || 'Erro ao reenviar ativação.');
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="space-y-8 font-mono text-xs">
      {/* Telemetria & Status Atual */}
      <div className="bg-surface-alt border border-ink-muted/20 p-6 md:p-8 relative shadow-sm space-y-6">
        <div className="absolute top-0 right-0 w-10 h-10 border-t border-r border-ink-muted/25 pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-ink-muted/20 pb-5">
          <div className="space-y-1">
            <div className="text-[11px] uppercase tracking-widest text-ink-muted">
              STATUS DA CONTA DE RECEBIMENTO // ASAAS SPLIT
            </div>
            <h2 className="font-heading text-xl md:text-2xl font-extrabold uppercase text-ink tracking-wider">
              {tenant.name}
            </h2>
          </div>

          <span
            className={`px-3.5 py-2 border text-xs font-extrabold uppercase tracking-wider w-fit ${statusMeta.classes}`}
          >
            {statusMeta.label}
          </span>
        </div>

        <p className="text-ink-muted font-sans text-sm leading-relaxed">
          {statusMeta.description}
        </p>

        {(tenant.asaasCommercialInfoExpiring ||
          tenant.asaasCommercialInfoExpired) && (
          <div className="bg-red-500/10 border border-red-500/40 p-4 text-red-600 dark:text-red-400 space-y-1">
            <div className="font-extrabold uppercase tracking-wider">
              {tenant.asaasCommercialInfoExpired
                ? '⚠ CONFIRMAÇÃO ANUAL DE DADOS EXPIRADA NO ASAAS'
                : '⚠ CONFIRMAÇÃO ANUAL DE DADOS PRÓXIMA DO VENCIMENTO'}
            </div>
            <p className="font-sans text-xs text-ink">
              Acesse sua conta no Asaas para confirmar ou atualizar seus dados
              comerciais e evitar bloqueios nos repasses automáticos.
            </p>
          </div>
        )}

        {/* Resumo Financeiro e Identificadores */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-surface border border-ink-muted/20 p-4 space-y-1">
            <div className="text-[11px] uppercase text-ink-muted">
              Taxa Administrativa da Organização
            </div>
            <div className="text-xl font-extrabold text-ink">
              {tenant.commissionRate.toFixed(2)}%
            </div>
            <div className="text-[11px] text-ink-muted font-sans">
              Retida automaticamente no Split sobre o valor do lote (tarifa do
              gateway rateada proporcionalmente no valor líquido).
            </div>
          </div>

          <div className="bg-surface border border-ink-muted/20 p-4 space-y-1">
            <div className="text-[11px] uppercase text-ink-muted">
              Modo de Integração
            </div>
            <div className="text-sm font-bold text-ink uppercase">
              {tenant.asaasAccountMode === 'SUBACCOUNT'
                ? 'Subconta Asaas (Não-BaaS)'
                : tenant.asaasAccountMode === 'EXTERNAL_WALLET'
                  ? 'Conta Asaas Existente (Wallet ID)'
                  : 'Não configurada'}
            </div>
            {tenant.asaasAccountNumber?.account && (
              <div className="text-[11px] text-ink-muted">
                Ag: {tenant.asaasAccountNumber.agency || '0001'} // Conta:{' '}
                {tenant.asaasAccountNumber.account}-
                {tenant.asaasAccountNumber.accountDigit || ''}
              </div>
            )}
          </div>

          <div className="bg-surface border border-ink-muted/20 p-4 space-y-1">
            <div className="text-[11px] uppercase text-ink-muted">
              Wallet ID de Repasse
            </div>
            {tenant.asaasWalletId ? (
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-xs font-bold text-ink truncate"
                  title={tenant.asaasWalletId}
                >
                  {tenant.asaasWalletId}
                </span>
                <button
                  type="button"
                  onClick={handleCopyWallet}
                  className="border border-ink-muted/30 hover:border-accent text-ink-muted hover:text-accent px-2 py-1 text-[10px] uppercase font-bold cursor-pointer shrink-0"
                >
                  {copiedWallet ? 'Copiado' : 'Copiar'}
                </button>
              </div>
            ) : (
              <div className="text-xs text-ink-muted uppercase">
                Pendente de cadastro
              </div>
            )}
          </div>
        </div>

        {/* Etapas KYC da Subconta Não-BaaS */}
        {tenant.asaasAccountMode === 'SUBACCOUNT' && (
          <div className="border-t border-ink-muted/20 pt-5 space-y-4">
            <div className="text-[11px] uppercase tracking-wider font-bold text-ink-muted">
              Acompanhamento Cadastral Asaas (Atualizado via Webhook)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div
                className={`border px-3.5 py-2.5 flex items-center justify-between ${kycPillClass(tenant.asaasCommercialInfoStatus)}`}
              >
                <span className="uppercase font-bold">Dados Comerciais</span>
                <span className="font-extrabold">
                  {tenant.asaasCommercialInfoStatus || 'PENDING'}
                </span>
              </div>
              <div
                className={`border px-3.5 py-2.5 flex items-center justify-between ${kycPillClass(tenant.asaasDocumentationStatus)}`}
              >
                <span className="uppercase font-bold">Documentação / Selfie</span>
                <span className="font-extrabold">
                  {tenant.asaasDocumentationStatus || 'PENDING'}
                </span>
              </div>
              <div
                className={`border px-3.5 py-2.5 flex items-center justify-between ${kycPillClass(tenant.asaasBankAccountStatus)}`}
              >
                <span className="uppercase font-bold">Conta Bancária</span>
                <span className="font-extrabold">
                  {tenant.asaasBankAccountStatus || 'PENDING'}
                </span>
              </div>
            </div>

            {tenant.asaasAccountStatus !== 'APPROVED' && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-surface border border-ink-muted/20 p-4">
                <div className="font-sans text-xs text-ink-muted">
                  Não recebeu o e-mail de ativação do Asaas em{' '}
                  <strong className="text-ink">
                    {tenant.asaasEmail || defaultEmail}
                  </strong>
                  ? O Asaas permite reenviar o link de definição de senha 1 vez.
                </div>
                <button
                  type="button"
                  disabled={resending || Boolean(tenant.asaasActivationResentAt)}
                  onClick={handleResendActivation}
                  className="border border-amber-500/40 hover:border-amber-500 text-amber-600 dark:text-amber-400 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2 text-xs uppercase font-extrabold tracking-wider cursor-pointer shrink-0 transition-colors"
                >
                  {tenant.asaasActivationResentAt
                    ? 'Link Já Reenviado (1/1)'
                    : resending
                      ? 'Reenviando...'
                      : 'Reenviar E-mail de Ativação'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Alertas de Feedback */}
      {errorMessage && (
        <div className="bg-red-500/10 border border-red-500/40 text-red-600 dark:text-red-400 p-4 uppercase font-bold">
          ✕ {errorMessage}
        </div>
      )}
      {successMessage && (
        <div className="bg-emerald-500/10 border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 p-4 uppercase font-bold">
          ✓ {successMessage}
        </div>
      )}

      {/* Formulário de Configuração (quando ainda não configurado ou wallet rejeitada) */}
      {canConfigure && (
        <div className="bg-surface-alt border border-ink-muted/20 p-6 md:p-8 shadow-sm space-y-6">
          <div className="flex flex-col sm:flex-row gap-3 border-b border-ink-muted/20 pb-5">
            <button
              type="button"
              onClick={() => {
                setActiveTab('SUBACCOUNT');
                setErrorMessage('');
              }}
              className={`px-5 py-3 text-xs uppercase font-extrabold tracking-wider border transition-colors cursor-pointer ${
                activeTab === 'SUBACCOUNT'
                  ? 'bg-emerald-500 text-black border-emerald-500'
                  : 'bg-surface text-ink-muted border-ink-muted/30 hover:text-ink'
              }`}
            >
              1. Criar Subconta Asaas Automática (Recomendado)
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('EXTERNAL_WALLET');
                setErrorMessage('');
              }}
              className={`px-5 py-3 text-xs uppercase font-extrabold tracking-wider border transition-colors cursor-pointer ${
                activeTab === 'EXTERNAL_WALLET'
                  ? 'bg-emerald-500 text-black border-emerald-500'
                  : 'bg-surface text-ink-muted border-ink-muted/30 hover:text-ink'
              }`}
            >
              2. Já tenho conta Asaas (Vincular Wallet ID)
            </button>
          </div>

          {activeTab === 'SUBACCOUNT' ? (
            <form onSubmit={handleCreateSubaccount} className="space-y-6">
              <div className="bg-surface border border-blue-500/30 p-4 font-sans text-xs text-ink-muted leading-relaxed">
                <strong className="text-ink">Como funciona:</strong> Criamos sua
                subconta Asaas automaticamente via API. Em seguida, o próprio
                Asaas envia um e-mail para você definir sua senha, validar seus
                documentos (KYC) e gerenciar saques via PIX/TED direto pelo app
                ou site do Asaas.
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-name"
                    className="block uppercase font-bold text-ink"
                  >
                    Nome Completo ou Razão Social *
                  </label>
                  <input
                    id="sub-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-email"
                    className="block uppercase font-bold text-ink"
                  >
                    E-mail de Acesso Asaas *
                  </label>
                  <input
                    id="sub-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-cpfcnpj"
                    className="block uppercase font-bold text-ink"
                  >
                    CPF (11 dígitos) ou CNPJ (14 dígitos) *
                  </label>
                  <input
                    id="sub-cpfcnpj"
                    type="text"
                    required
                    placeholder="Somente números ou formatado"
                    value={cpfCnpj}
                    onChange={(e) => setCpfCnpj(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-income"
                    className="block uppercase font-bold text-ink"
                  >
                    Faturamento / Renda Mensal (R$) *
                  </label>
                  <input
                    id="sub-income"
                    type="number"
                    required
                    min="1"
                    step="0.01"
                    placeholder="Ex: 15000"
                    value={incomeValue}
                    onChange={(e) => setIncomeValue(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                {!isPj ? (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="sub-birth"
                      className="block uppercase font-bold text-ink"
                    >
                      Data de Nascimento (Pessoa Física) *
                    </label>
                    <input
                      id="sub-birth"
                      type="date"
                      required
                      value={birthDate}
                      onChange={(e) => setBirthDate(e.target.value)}
                      className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                    />
                  </div>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="sub-company-type"
                        className="block uppercase font-bold text-ink"
                      >
                        Tipo de Empresa (CNPJ) *
                      </label>
                      <select
                        id="sub-company-type"
                        value={companyType}
                        onChange={(e) => setCompanyType(e.target.value)}
                        className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                      >
                        <option value="MEI">MEI</option>
                        <option value="LIMITED">LTDA (LIMITED)</option>
                        <option value="INDIVIDUAL">Empresário Individual</option>
                        <option value="ASSOCIATION">Associação</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="sub-tax-regime"
                        className="block uppercase font-bold text-ink"
                      >
                        Regime Tributário (Opcional PJ)
                      </label>
                      <select
                        id="sub-tax-regime"
                        value={taxRegime}
                        onChange={(e) => setTaxRegime(e.target.value)}
                        className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                      >
                        <option value="MEI">MEI</option>
                        <option value="NATIONAL_SIMPLE">Simples Nacional</option>
                        <option value="NORMAL_REGIME">
                          Regime Normal (Lucro Presumido/Real)
                        </option>
                        <option value="UNKNOWN">Não informado / Outro</option>
                      </select>
                    </div>
                  </>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-mobile"
                    className="block uppercase font-bold text-ink"
                  >
                    Telefone Celular com DDD *
                  </label>
                  <input
                    id="sub-mobile"
                    type="tel"
                    required
                    placeholder="(11) 99999-9999"
                    value={mobilePhone}
                    onChange={(e) => setMobilePhone(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-phone"
                    className="block uppercase font-bold text-ink"
                  >
                    Telefone Fixo (Opcional)
                  </label>
                  <input
                    id="sub-phone"
                    type="tel"
                    placeholder="(11) 3333-4444"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-cep"
                    className="block uppercase font-bold text-ink"
                  >
                    CEP *
                  </label>
                  <input
                    id="sub-cep"
                    type="text"
                    required
                    placeholder="00000-000"
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-address"
                    className="block uppercase font-bold text-ink"
                  >
                    Logradouro *
                  </label>
                  <input
                    id="sub-address"
                    type="text"
                    required
                    placeholder="Av. Paulista"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-number"
                    className="block uppercase font-bold text-ink"
                  >
                    Número *
                  </label>
                  <input
                    id="sub-number"
                    type="text"
                    required
                    placeholder="1000"
                    value={addressNumber}
                    onChange={(e) => setAddressNumber(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-province"
                    className="block uppercase font-bold text-ink"
                  >
                    Bairro *
                  </label>
                  <input
                    id="sub-province"
                    type="text"
                    required
                    placeholder="Centro"
                    value={province}
                    onChange={(e) => setProvince(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sub-complement"
                    className="block uppercase font-bold text-ink"
                  >
                    Complemento (Opcional)
                  </label>
                  <input
                    id="sub-complement"
                    type="text"
                    placeholder="Sala 502"
                    value={complement}
                    onChange={(e) => setComplement(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>

                <div className="space-y-1.5 md:col-span-2">
                  <label
                    htmlFor="sub-site"
                    className="block uppercase font-bold text-ink"
                  >
                    Site / Instagram da Organização (Opcional)
                  </label>
                  <input
                    id="sub-site"
                    type="url"
                    placeholder="https://suaorganizacao.com.br"
                    value={site}
                    onChange={(e) => setSite(e.target.value)}
                    className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-black text-xs uppercase py-4 tracking-widest font-extrabold transition-colors cursor-pointer"
              >
                {submitting
                  ? 'CRIANDO SUBCONTA NO ASAAS...'
                  : 'CRIAR SUBCONTA ASAAS AGORA'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLinkExternalWallet} className="space-y-6">
              <div className="bg-surface border border-amber-500/30 p-4 font-sans text-xs text-ink-muted leading-relaxed">
                <strong className="text-ink">Onde encontrar seu Wallet ID:</strong>{' '}
                Acesse sua conta no Asaas em{' '}
                <strong>Integrações &gt; Chaves de API</strong> (ou via API{' '}
                <code>GET /v3/wallets</code>) e copie o identificador UUID da sua
                carteira. Por segurança, o administrador da plataforma validará o
                vínculo antes de liberar a publicação de eventos pagos.
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="ext-wallet"
                  className="block uppercase font-bold text-ink"
                >
                  Wallet ID da sua Conta Asaas (UUID) *
                </label>
                <input
                  id="ext-wallet"
                  type="text"
                  required
                  placeholder="Ex: 48548710-9baa-4ec1-a11f-9010193527c6"
                  value={externalWalletId}
                  onChange={(e) => setExternalWalletId(e.target.value)}
                  className="w-full bg-surface border border-ink-muted/30 text-ink px-4 py-3 outline-none focus:border-accent font-mono"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-black text-xs uppercase py-4 tracking-widest font-extrabold transition-colors cursor-pointer"
              >
                {submitting
                  ? 'ENVIANDO PARA VALIDAÇÃO...'
                  : 'ENVIAR WALLET ID PARA VALIDAÇÃO'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
