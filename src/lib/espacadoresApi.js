// Acesso ao Supabase do fluxo de instalação de espaçadores e poda de árvore.
// As regras ficam em ./espacadores (puro, testado); aqui só I/O.
import { supabase, fetchAll } from './supabase';
import {
  isEspacador, isPoda, TIPOS_SERVICO, normalizarTrafo, ordenarResultadosTrafo, proximoIdVD,
  entradaHist, formatarCoordenada, validarCoordenadaVao, coordenadaComVirgula, MENSAGEM_COORDENADA, montarPayloadInicio, montarPayloadTransicao, montarPayloadExclusao, montarPayloadCorrecao,
  validarArquivo, caminhoArquivo, tipoEquipeValido, areaValida, trafoBase, areaConhecidaDoTrafo, localConhecidaDoTrafo,
} from './espacadores';

const BUCKET = 'levantamentos';
const agora = () => new Date().toISOString();

export const buscarServicosPorTrafo = async (texto, tipoServico = 'espacador') => {
  const alvo = normalizarTrafo(texto);
  if (!alvo) return [];
  const padrao = `%${alvo.replace(/[%_\\]/g, '\\$&')}%`;
  const { data, error } = await supabase
    .from('servicos')
    .select('*')
    .ilike('equip', padrao)
    .neq('status', 'cancelado');
  if (error) throw error;
  return ordenarResultadosTrafo((data || []).filter(tipoServico === 'poda' ? isPoda : isEspacador), alvo);
};

// O que já se sabe do trafo por outros serviços dele (qualquer tipo, etapa ou status):
// { area: { area, servicoId, criadoEm } | null, local: string | null }
export const buscarDadosDoTrafo = async (texto) => {
  const base = trafoBase(texto);
  if (!base) return { area: null, local: null };
  const { data, error } = await supabase
    .from('servicos')
    .select('id, equip, local, dtCadastro')
    .ilike('equip', `%${base.replace(/[%_\\]/g, '\\$&')}%`);
  if (error) throw error;
  const servicos = (data || []).filter(s => trafoBase(s.equip) === base);
  if (!servicos.length) return { area: null, local: null };
  const { data: vaos, error: erroVaos } = await supabase
    .from('vaos')
    .select('area, criado_em, servico_id')
    .in('servico_id', servicos.map(s => s.id));
  if (erroVaos) throw erroVaos;
  return { area: areaConhecidaDoTrafo(texto, vaos, servicos), local: localConhecidaDoTrafo(texto, servicos) };
};

export const criarServicoDoFluxo = async ({ equip, local, coord, tipoServico = 'espacador' }, user) => {
  const tipo = TIPOS_SERVICO[tipoServico] || TIPOS_SERVICO.espacador;
  const { data: ultimo, error: erroUltimo } = await supabase
    .from('servicos').select('id').order('dtCadastro', { ascending: false }).limit(1);
  if (erroUltimo) throw erroUltimo;
  const t = agora();
  const novo = {
    id: proximoIdVD(ultimo?.[0]?.id),
    tipo: 'NSIS',
    desc: tipo.descNovo,
    equip: equip.trim(),
    local: local.trim(),
    coord: coord.trim(),
    data: t.slice(0, 10),
    status: 'cadastrado',
    numServ: '',
    autor: user.label,
    matriculaAutor: user.matricula,
    dtCadastro: t,
    hist: [entradaHist(user, tipo.cadastrado, t)],
  };
  const { data, error } = await supabase.from('servicos').insert(novo).select().single();
  if (error) throw error;
  return data;
};

export const iniciarInstalacao = async (servico, user, { criadoPelaInstalacao = false } = {}) => {
  const payload = montarPayloadInicio(servico, { user, agora: agora(), criadoPelaInstalacao });
  const { data, error } = await supabase
    .from('servicos').update(payload)
    .eq('id', servico.id).is('etapa_espacador', null)
    .select();
  if (error) throw error;
  if (!data?.length) throw new Error('Este serviço já foi iniciado por outra pessoa. Abra-o pela lista de Instalações.');
  return data[0];
};

// O update só acontece se a etapa no banco ainda for a que o usuário viu
export const aplicarTransicao = async (servico, acao, opcoes = {}) => {
  const payload = montarPayloadTransicao(servico, acao, { ...opcoes, agora: agora() });
  const { data, error } = await supabase
    .from('servicos').update(payload)
    .eq('id', servico.id).eq('etapa_espacador', servico.etapa_espacador)
    .select();
  if (error) throw error;
  if (!data?.length) throw new Error('Este serviço mudou de etapa enquanto você trabalhava. Confira a lista atualizada e tente de novo.');
  return data[0];
};

// Tira o serviço do fluxo (só se ainda estiver em instalação no banco) e apaga o vão
export const excluirInstalacao = async (servico, user) => {
  const payload = montarPayloadExclusao(servico, { user, agora: agora() });
  const { data, error } = await supabase
    .from('servicos').update(payload)
    .eq('id', servico.id).eq('etapa_espacador', 'instalacao').neq('status', 'cancelado')
    .select();
  if (error) throw error;
  if (!data?.length) throw new Error('Este serviço mudou de etapa ou já foi excluído. Confira a lista atualizada.');
  const { error: erroVaos } = await supabase.from('vaos').delete().eq('servico_id', servico.id);
  if (erroVaos) throw erroVaos;
};

// Apaga o serviço do banco de vez (os vãos saem junto pelo ON DELETE CASCADE). Não tem volta.
export const apagarInstalacaoDefinitivo = async (servico) => {
  const { error } = await supabase.from('servicos').delete().eq('id', servico.id);
  if (error) throw error;
};

export const carregarServico = async (id) => {
  const { data, error } = await supabase.from('servicos').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
};

export const carregarServicosFluxo = async () => {
  const { data, error } = await fetchAll(() => supabase.from('servicos').select('*').not('etapa_espacador', 'is', null));
  if (error) throw error;
  return data;
};

export const carregarTodosVaos = async () => {
  const { data, error } = await fetchAll(() => supabase.from('vaos').select('*'));
  if (error) throw error;
  return data;
};

export const carregarVaos = async (servicoId) => {
  const { data, error } = await supabase.from('vaos').select('*').eq('servico_id', servicoId).order('numero');
  if (error) throw error;
  return data || [];
};

// Cria o vão único do serviço (numero = 1) ou atualiza o existente
export const salvarDadosVao = async (servicoId, vao, campos) => {
  const query = vao
    ? supabase.from('vaos').update(campos).eq('id', vao.id)
    : supabase.from('vaos').insert({ servico_id: servicoId, numero: 1, ...campos });
  const { data, error } = await query.select().single();
  if (error) throw error;
  return data;
};

const enviarArquivo = async (vao, tipo, file, sufixo) => {
  const path = caminhoArquivo(vao.servico_id, vao.numero, tipo, file.name, sufixo);
  const { error } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type });
  if (error) throw error;
  return supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
};

// Uma foto de cada: a nova substitui a anterior. Se o envio falhar, o banco não muda.
export const trocarFoto = async (vao, tipo, file) => {
  const erro = validarArquivo(file);
  if (erro) throw new Error(erro);
  const url = await enviarArquivo(vao, tipo, file, String(Date.now()));
  return salvarDadosVao(vao.servico_id, vao, { [tipo === 'antes' ? 'fotos_antes' : 'fotos_depois']: [url] });
};

// Correção por quem fecha: grava o vão e os dados do serviço e registra o que mudou no histórico
export const corrigirInstalacao = async (servico, vao, { camposVao = {}, camposServico = {}, mensagens = [] }, user) => {
  if (Object.keys(camposVao).length) await salvarDadosVao(servico.id, vao, camposVao);
  const payload = { ...camposServico, ...montarPayloadCorrecao(servico, mensagens, { user, agora: agora() }) };
  if (!Object.keys(payload).length) return;
  const { error } = await supabase.from('servicos').update(payload).eq('id', servico.id);
  if (error) throw error;
};

// Novo serviço (espaçador ou poda): vincula (ou cria) o serviço, grava o vão com as fotos e envia para o fechamento.
// Se falhar depois do vínculo, o serviço fica em "Em instalação" para o despachante terminar.
export const registrarInstalacao = async ({ servico, novo, tipoServico = 'espacador', fotoAntes, fotoDepois, coordAntes, coordDepois, qtd, equipe, tipoEquipe, area }, user) => {
  const criadoPelaInstalacao = !servico;
  // Vão: digitada e gravada como "-18,844040 -41,957216". Serviço novo: formato padrão do sistema
  [coordAntes, coordDepois].forEach(c => {
    const v = validarCoordenadaVao(c);
    if (!v.ok) throw new Error(MENSAGEM_COORDENADA[v.motivo] || 'Informe as coordenadas do antes e do depois.');
  });
  const antes = coordenadaComVirgula(coordAntes);
  const depois = coordenadaComVirgula(coordDepois);
  const nomeEquipe = String(equipe ?? '').trim();
  if (!nomeEquipe) throw new Error('Informe a equipe.');
  const tipoEquipeGravar = tipoEquipeValido(tipoEquipe);
  if (!tipoEquipeGravar) throw new Error('Informe o tipo de equipe (UMPLA, DUPLA ou MOTO).');
  const areaGravar = areaValida(area);
  if (!areaGravar) throw new Error('Informe se o serviço é rural ou urbano.');
  const base = servico || await criarServicoDoFluxo({ ...novo, tipoServico, coord: formatarCoordenada(coordAntes) }, user);
  const iniciado = await iniciarInstalacao(base, user, { criadoPelaInstalacao });
  try {
    // Uma exclusão que falhou no meio pode ter deixado um vão órfão para este serviço
    const { error: erroOrfao } = await supabase.from('vaos').delete().eq('servico_id', iniciado.id);
    if (erroOrfao) throw erroOrfao;
    let vao = await salvarDadosVao(iniciado.id, null, {
      coord_antes: antes, coord_depois: depois, qtd_espacadores: Number(qtd), equipe: nomeEquipe, tipo_equipe: tipoEquipeGravar, area: areaGravar,
    });
    vao = await trocarFoto(vao, 'antes', fotoAntes);
    await trocarFoto(vao, 'depois', fotoDepois);
    await aplicarTransicao(iniciado, 'enviar', { user });
  } catch (e) {
    const erro = new Error(`O serviço foi salvo incompleto em ${iniciado.id}. Abra-o em Em instalação para terminar. (${e.message})`);
    erro.servicoId = iniciado.id;
    throw erro;
  }
  return iniciado.id;
};

export const assinarMudancas = (canal, onChange) => {
  const ch = supabase.channel(canal)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'servicos' }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'vaos' }, onChange)
    .subscribe();
  return () => supabase.removeChannel(ch);
};
