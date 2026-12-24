import { Injectable, signal, computed, effect, OnDestroy } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, finalize, timeout } from 'rxjs';
import { environment } from '../../../../environments/environment';

export interface LinhaChangeEvent {
  slot: string | null;
  pagina: number;
  diaIdx: number | null;
}

/** Uma "linha vermelha" salva: aponta para um slot/dia/página do jogador. */
export interface LinhaItem {
  id: string;
  nome: string;
  slot: string | null;
  pagina: number;
  diaIdx: number | null;
  cor: string;
  desde: number;
}

/** Paleta do criador aleatório. A primeira é o vermelho tradicional. */
export const CORES_LINHA = [
  '#ef4444', '#f97316', '#eab308', '#22c55e',
  '#06b6d4', '#3b82f6', '#a855f7', '#ec4899',
];

/**
 * Payload do servidor E cache local. A posição (slot/pagina/diaIdx/ativaId)
 * circula no servidor só como "última posição da frota": um navegador novo
 * (sem localStorage) adota ela UMA vez, para abrir no lugar certo — depois
 * disso cada navegador é independente e o que se sincroniza entre eles é a
 * lista de linhas, com o sítio de cada uma dentro dela.
 */
interface LinhaState {
  slot: string | null;
  pagina: number;
  diaIdx: number | null;
  desde: number;
  linhas?: LinhaItem[];
  ativaId?: string | null;
  /** Lápides: sem elas, uma linha removida reaparecia quando outro cliente
   *  com estado antigo fazia merge e voltava a publicar a lista. */
  removidas?: string[];
}

@Injectable({ providedIn: 'root' })
export class LinhaVermelhaService implements OnDestroy {

  private readonly apiUrl = environment.API_URL + '/api/v1/linha-vermelha';

  readonly slot = signal<string | null>(null);
  readonly pagina = signal(0);
  readonly diaIdx = signal<number | null>(null);
  readonly desde = signal(0);

  /** Linhas criadas: conteúdo COMPARTILHADO entre todos os navegadores. */
  readonly linhas = signal<LinhaItem[]>([]);
  readonly removidas = signal<string[]>([]);
  /** Qual linha ESTE navegador segue: posição LOCAL de cada navegador. */
  readonly ativaId = signal<string | null>(null);
  readonly linhaAtiva = computed(() => this.linhas().find(l => l.id === this.ativaId()) ?? null);

  readonly mudanca$ = new BehaviorSubject<LinhaChangeEvent | null>(null);

  private _pollTimer: any;
  /** Um GET do polling por vez: sem isto, uma resposta perdida acumulava uma
   *  fila nova a cada 1.5 s e o navegador ficava sem conexões para o resto. */
  private _pollEmVoo = false;
  /** Linha fixada pela rota do player (/tv/ao-vivo/linha/:id). Enquanto houver
   *  fixação, a lista compartilhada é atualizada normalmente, mas a posição
   *  desta aba não muda com o que outra aba grava — cada aba fica na sua
   *  linha, mesmo sendo o localStorage um só por navegador. */
  private _linhaFixa: string | null = null;
  private _lastServerState: string = '';
  /** Lápides realmente criadas nesta sessão. O `removidas` salvo no
   *  localStorage não pode apagar linhas que o servidor ainda mantém: ele é
   *  só um cache e pode estar desatualizado numa aba/dispositivo novo. */
  private readonly _remocoesPendentes = new Set<string>();
  private readonly _readicoesPendentes = new Set<string>();
  private _removidasServidor: string[] = [];
  private _http: HttpClient | null = null;
  /** true quando este navegador já tem posição própria (restaurada do
   *  localStorage, escolhida aqui ou publicada ao servidor). A posição que
   *  vem do polling é aplicada UMA vez só — num navegador novo, para ele
   *  abrir onde a frota está — e depois nunca mais: mudar num navegador
   *  não move os outros. */
  private _temPosicaoPropria = false;

  private _storageHandler = (e: StorageEvent) => {
    if (e.key !== this._chave()) return;
    this._recuperar();
    // Outra aba gravou: a lista vale; a posição desta aba é a da linha
    // fixada (vem da lista), nunca a gravada por quem está em outra linha.
    if (this._linhaFixa) {
      if (this.linhas().some(l => l.id === this._linhaFixa)) {
        this._aplicarFixa();
      } else if (this.linhas().length > 0) {
        // A linha desta aba foi apagada em outra aba: volta pro "agora" em
        // vez de adotar a linha de quem apagou.
        this._linhaFixa = null;
        this.ativaId.set(null);
        this.slot.set(null);
        this.diaIdx.set(null);
        this.desde.set(0);
      }
    }
    this.mudanca$.next({
      slot: this.slot(),
      pagina: this.pagina(),
      diaIdx: this.diaIdx(),
    });
  };

  constructor(http: HttpClient) {
    this._http = http;
    effect(() => this._persistirLocal(), { allowSignalWrites: false });
    this._recuperar();
    window.addEventListener('storage', this._storageHandler);
    this._startPolling();
  }

  ngOnDestroy(): void {
    window.removeEventListener('storage', this._storageHandler);
    if (this._pollTimer) clearInterval(this._pollTimer);
  }

  private _chave(): string {
    return `linha-vermelha`;
  }

  private _estado(): LinhaState {
    return {
      slot: this.slot(),
      pagina: this.pagina(),
      diaIdx: this.diaIdx(),
      desde: this.desde(),
      linhas: this.linhas(),
      ativaId: this.ativaId(),
      removidas: this.removidas(),
    };
  }

  private _normalizarLinhas(value: unknown): LinhaItem[] {
    if (!Array.isArray(value)) return [];
    return value.filter((l: any) => l && typeof l === 'object').map((l: any) => ({
      id: String(l.id ?? this._novoId()),
      nome: String(l.nome ?? 'Linha'),
      slot: typeof l.slot === 'string' ? l.slot : null,
      pagina: Number(l.pagina) || 0,
      diaIdx: l.diaIdx === null || l.diaIdx === undefined ? null : Number(l.diaIdx),
      cor: typeof l.cor === 'string' && l.cor ? l.cor : CORES_LINHA[0],
      desde: Number(l.desde) || Date.now(),
    })).slice(-12);
  }

  private _normalizarRemovidas(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((id: any) => typeof id === 'string').map(String).slice(-50);
  }

  /** Server tombstones + remoções feitas agora; nunca o cache local antigo.
   *  Uma linha recriada nesta sessão volta a valer, mesmo se o servidor ainda
   *  tiver a lápide antiga — a nova lista é publicada logo em seguida. */
  private _removidasComPendentes(): string[] {
    const servidor = this._removidasServidor.filter(id => !this._readicoesPendentes.has(id));
    const locais = Array.from(this._remocoesPendentes).filter(id => !this._readicoesPendentes.has(id));
    return Array.from(new Set([...servidor, ...locais])).slice(-50);
  }

  private _novoId(): string {
    return `linha-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  private _persistirLocal(): void {
    try {
      const estado = this._estado();
      if (this._linhaFixa) {
        // Aba fixada não disputa o slot de posição (um só por navegador):
        // gravar a "sua" a cada evento empurrava a outra aba em vaivém
        // infinito. A posição é publicada uma vez na ativação da linha
        // (fixarLinha); depois os campos de posição ecoam o guardado e só
        // a lista compartilhada muda por aqui.
        const guardado = localStorage.getItem(this._chave());
        if (guardado) {
          try {
            const previo = JSON.parse(guardado);
            if ('slot' in previo) estado.slot = previo.slot ?? null;
            if (typeof previo.pagina === 'number') estado.pagina = previo.pagina;
            if ('diaIdx' in previo) estado.diaIdx = previo.diaIdx ?? null;
            if ('desde' in previo) estado.desde = Number(previo.desde) || 0;
            if ('ativaId' in previo) estado.ativaId = previo.ativaId ?? null;
          } catch { /* cache corrompido: publica o estado como está */ }
        }
      }
      localStorage.setItem(this._chave(), JSON.stringify(estado));
    } catch { }
  }

  private _recuperar(): void {
    try {
      const data = localStorage.getItem(this._chave());
      if (!data) return;
      const parsed = JSON.parse(data);
      // Este navegador já tem história própria: a posição do servidor não
      // pode mais sobrescrever a dele.
      this._temPosicaoPropria = true;
      this.removidas.set(this._normalizarRemovidas(parsed.removidas));
      this.linhas.set(this._normalizarLinhas(parsed.linhas).filter(l => !this.removidas().includes(l.id)));
      // Aba fixada numa linha de rota: a posição NÃO vem do que outra aba
      // gravou — ela é a da própria linha fixada (aplicada por _aplicarFixa),
      // senão duas abas do mesmo navegador se atropelariam.
      if (this._linhaFixa) return;
      this.slot.set(parsed.slot ?? null);
      this.pagina.set(parsed.pagina ?? 0);
      this.diaIdx.set(parsed.diaIdx ?? null);
      this.desde.set(parsed.desde ?? 0);
      this.ativaId.set(parsed.ativaId ?? null);
    } catch { }
  }

  /** Posição desta aba quando há linha fixada: os dados da linha (o sítio
   *  dela) vêm da lista compartilhada, atualizada pelo polling ou por outra
   *  aba. Retorna true se algo mudou. */
  private _aplicarFixa(): boolean {
    const fixa = this._linhaFixa;
    if (!fixa) return false;
    const linha = this.linhas().find(l => l.id === fixa);
    if (!linha) return false;
    let mudou = false;
    if (this.ativaId() !== linha.id) { this.ativaId.set(linha.id); mudou = true; }
    if (this.slot() !== linha.slot) { this.slot.set(linha.slot); mudou = true; }
    if (this.pagina() !== linha.pagina) { this.pagina.set(linha.pagina); mudou = true; }
    if (this.diaIdx() !== linha.diaIdx) { this.diaIdx.set(linha.diaIdx); mudou = true; }
    return mudou;
  }

  private _startPolling(): void {
    this._pollTimer = setInterval(() => this._fetchServerState(), 1500);
    this._fetchServerState();
  }

  private _fetchServerState(): void {
    if (!this._http || this._pollEmVoo) return;
    // Voo único + timeout: uma resposta que nunca chega é abortada em 8 s —
    // o navegador descarta aquela conexão envenenada e o GET seguinte já sai
    // por uma conexão nova, em vez de a fila crescer para sempre.
    this._pollEmVoo = true;
    this._http.get<LinhaState>(this.apiUrl).pipe(
      timeout(8000),
      finalize(() => { this._pollEmVoo = false; }),
    ).subscribe({
      next: (state) => {
        // A novidade é decidida só pelo conteúdo COMPARTILHADO (linhas e
        // lápides): a posição que vem do servidor não move mais este
        // navegador, então ela não conta como mudança.
        const key = JSON.stringify({ linhas: state.linhas, removidas: state.removidas });
        if (key === this._lastServerState) return;
        this._lastServerState = key;

        // Posição (linha ativa, semana, horário) é LOCAL de cada navegador.
        // Ela é lida daqui uma ÚNICA vez — quando este navegador ainda não
        // tem posição nenhuma (aparelho novo) — para abrir onde a frota está;
        // depois disso o polling nunca mais toca na posição, então mudar num
        // navegador não move as outras instâncias.
        let mudouPosicao = false;
        if (this._linhaFixa) {
          // Aba fixada: a posição vem da própria linha (abaixo), não da frota.
          this._temPosicaoPropria = true;
        } else if (!this._temPosicaoPropria && typeof state.pagina === 'number') {
          this._temPosicaoPropria = true;
          this.slot.set(state.slot ?? null);
          this.pagina.set(state.pagina);
          this.diaIdx.set(state.diaIdx ?? null);
          this.desde.set(state.desde ?? 0);
          this.ativaId.set(state.ativaId ?? null);
          mudouPosicao = true;
        }

        this._removidasServidor = this._normalizarRemovidas(state.removidas);
        const removidas = this._removidasComPendentes();
        this.removidas.set(removidas);
        const linhas = this._normalizarLinhas(state.linhas).filter(l => !removidas.includes(l.id));
        this.linhas.set(linhas);

        // Linha fixada pela rota: a lista nova vale e a posição desta aba é
        // reafirmada com os dados da linha (inclusive a página, quando a
        // grade moveu a linha de semana).
        if (this._linhaFixa && this._aplicarFixa()) mudouPosicao = true;

        // Linha apagada em outro navegador: quem estava nela aqui volta pro
        // "agora" (mesmo efeito do removerLinha local). A lista é
        // compartilhada, então a apagagem chega; o que continua local é a
        // posição de cada navegador.
        const ativa = this.ativaId();
        if (ativa && !linhas.some(l => l.id === ativa)) {
          if (ativa === this._linhaFixa) this._linhaFixa = null;
          this.ativaId.set(null);
          this.slot.set(null);
          this.diaIdx.set(null);
          this.desde.set(0);
          mudouPosicao = true;
        }

        if (mudouPosicao) {
          this.mudanca$.next({
            slot: this.slot(),
            pagina: this.pagina(),
            diaIdx: this.diaIdx(),
          });
        }
      },
      error: () => { },
    });
  }

  private _pushServerState(forcar = false): void {
    if (!this._http) return;
    const http = this._http;
    const local = this._estado();
    const pendentes = Array.from(this._remocoesPendentes);
    const readicoes = Array.from(this._readicoesPendentes);

    const enviar = (estado: LinhaState): void => {
      // Publicar é assumir uma posição: a partir daqui este navegador tem
      // posição própria e não adota mais a que vem do servidor.
      this._temPosicaoPropria = true;
      // O cache de novidade vale só pelo conteúdo compartilhado — o GET
      // seguinte volta com a MESMA lista e não precisa reaplicar nada.
      this._lastServerState = JSON.stringify({ linhas: estado.linhas, removidas: estado.removidas });
      http.post(this.apiUrl, estado).subscribe({
        next: () => {
          // Libera só o que realmente chegou ao servidor neste envio.
          pendentes.forEach(id => this._remocoesPendentes.delete(id));
          readicoes.forEach(id => this._readicoesPendentes.delete(id));
        },
        error: () => { },
      });
    };

    // Troca de página é local e imediata: publica direto, sem o GET/merge que
    // podia devolver um estado mais antigo e reapagar a página escolhida.
    if (forcar) {
      enviar({ ...local, removidas: this._removidasComPendentes() });
      return;
    }

    // Merge com o que já está no servidor: um cliente que abriu a página antes
    // das linhas serem criadas não pode apagar a lista ao publicar seu estado.
    http.get<LinhaState>(this.apiUrl).subscribe({
      next: (remoto) => {
        this._removidasServidor = this._normalizarRemovidas(remoto.removidas);
        const excluidas = new Set(this._removidasComPendentes());
        const mapa = new Map<string, LinhaItem>();
        for (const l of this._normalizarLinhas(remoto.linhas)) {
          if (!excluidas.has(l.id)) mapa.set(l.id, l);
        }
        for (const l of local.linhas ?? []) {
          if (excluidas.has(l.id)) continue;
          const atual = mapa.get(l.id);
          if (!atual || l.desde >= atual.desde) mapa.set(l.id, l);
        }
        const linhas = Array.from(mapa.values()).slice(-12);
        const removidas = Array.from(excluidas).slice(-50);
        this.linhas.set(linhas);
        this.removidas.set(removidas);
        enviar({ ...local, linhas, removidas });
      },
      error: () => enviar({ ...local, removidas: this._removidasComPendentes() }),
    });
  }

  /** Cria (ou atualiza) uma linha sem torná-la ativa. */
  adicionarLinha(dados: {
    id?: string;
    nome?: string;
    slot: string | null;
    pagina: number;
    diaIdx: number | null;
    cor?: string;
  }): LinhaItem {
    const id = dados.id ?? this._novoId();
    const linha: LinhaItem = {
      id,
      nome: dados.nome ?? this._nomePadrao(dados.slot, dados.pagina, dados.diaIdx),
      slot: dados.slot,
      pagina: dados.pagina,
      diaIdx: dados.diaIdx,
      cor: dados.cor ?? CORES_LINHA[0],
      desde: Date.now(),
    };
    const outras = this.linhas().filter(l => l.id !== id);
    this.linhas.set([...outras, linha].slice(-12));
    if (this.removidas().includes(id)) {
      this.removidas.set(this.removidas().filter(x => x !== id));
    }
    // Recriar uma linha remove a lápide mesmo que ela ainda exista no servidor.
    this._remocoesPendentes.delete(id);
    this._readicoesPendentes.add(id);
    this._pushServerState();
    return linha;
  }

  private _nomePadrao(slot: string | null, pagina: number, diaIdx: number | null): string {
    const dias = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM'];
    const dia = diaIdx !== null && dias[diaIdx] ? dias[diaIdx] : 'HOJE';
    return `P${pagina + 1} · ${dia} ${slot ?? ''}`.trim();
  }

  /** Faz uma linha salva virar a linha que o ao-vivo segue. */
  ativarLinha(id: string): boolean {
    const linha = this.linhas().find(l => l.id === id);
    if (!linha) return false;
    // Trocar de linha é LOCAL: só este navegador muda. O sítio da linha vem
    // guardado nela mesma (slot/pagina/diaIdx), então cada linha restaura a
    // própria posição sem mexer nas outras nem nos outros navegadores.
    this._temPosicaoPropria = true;
    this.ativaId.set(id);
    this.slot.set(linha.slot);
    this.pagina.set(linha.pagina);
    this.diaIdx.set(linha.diaIdx);
    this.desde.set(Date.now());
    this.mudanca$.next({ slot: linha.slot, pagina: linha.pagina, diaIdx: linha.diaIdx });
    return true;
  }

  /**
   * Usado pela rota /tv/ao-vivo/pagina/:pagina. Se a linha vier de um link
   * compartilhado e não existir no servidor, ela é criada antes de ativar.
   */
  ativarPorRota(pagina: number, slot: string | null, diaIdx: number | null, cor?: string, id?: string): void {
    const existente = id ? this.linhas().find(l => l.id === id) : null;
    if (existente) {
      this.ativarLinha(existente.id);
      return;
    }
    const linha = this.adicionarLinha({
      id: id ?? undefined,
      nome: this._nomePadrao(slot, pagina, diaIdx),
      slot,
      pagina,
      diaIdx,
      cor: cor ?? CORES_LINHA[0],
    });
    this.ativarLinha(linha.id);
  }

  /**
   * Fixa esta aba numa linha de rota (/tv/ao-vivo/linha/:id). Enquanto houver
   * fixação, o que outra aba gravar no localStorage atualiza só a lista
   * compartilhada — a posição desta aba é sempre a da linha fixada. É o que
   * permite duas abas do MESMO navegador verem linhas diferentes: sem a
   * fixação, o `ativaId` (um só por navegador) atropelava a linha da rota.
   */
  fixarLinha(id: string | null): void {
    const trocou = this._linhaFixa !== id;
    this._linhaFixa = id;
    if (!id) return;
    if (this.linhas().some(l => l.id === id)) {
      this.ativarLinha(id);
      if (trocou) this._publicarPosicaoFixa();
    }
  }

  /** A ativação da linha da rota publica a posição UMA vez: é o que faz a
   *  grade (aba sem fixação) mostrar a linha recém-aberta e gravar a página
   *  nela quando o usuário trocar de semana — aí a linha muda na lista e a
   *  aba fixada acompanha. Depois disso os persists desta aba ecoam o que já
   *  está guardado (ver _persistirLocal), então não há vaivém de posição. */
  private _publicarPosicaoFixa(): void {
    try {
      localStorage.setItem(this._chave(), JSON.stringify(this._estado()));
    } catch { }
  }

  removerLinha(id: string): void {
    this.linhas.set(this.linhas().filter(l => l.id !== id));
    this._readicoesPendentes.delete(id);
    this._remocoesPendentes.add(id);
    if (!this.removidas().includes(id)) {
      this.removidas.set([...this.removidas(), id].slice(-50));
    }
    if (this.ativaId() === id) {
      this.ativaId.set(null);
      this.slot.set(null);
      this.diaIdx.set(null);
      this.desde.set(0);
      this.mudanca$.next({ slot: null, pagina: this.pagina(), diaIdx: null });
    }
    this._pushServerState();
  }

  /** Compatibilidade com os controles antigos da grade (00:00 / dia / horário). */
  definir(slot: string, pagina: number, diaIdx: number): void {
    const linha = this.adicionarLinha({
      id: 'linha-manual',
      nome: this._nomePadrao(slot, pagina, diaIdx),
      slot,
      pagina,
      diaIdx,
      cor: CORES_LINHA[0],
    });
    this.ativaId.set(linha.id);
    this.slot.set(slot);
    this.pagina.set(pagina);
    this.diaIdx.set(diaIdx);
    this.desde.set(Date.now());
    this.mudanca$.next({ slot, pagina, diaIdx });
    this._pushServerState();
  }

  /**
   * A grade registra a página exibida; o player (e as outras abas DESTE
   * navegador) seguem. A página também é gravada na linha ativa — é o sítio
   * dela — e vai ao servidor como conteúdo da lista, sem mover a posição de
   * nenhum outro navegador.
   */
  acompanharPagina(pagina: number): void {
    if (this.pagina() === pagina) return;
    this.pagina.set(pagina);
    const ativa = this.linhaAtiva();
    if (ativa) {
      this.linhas.set(this.linhas().map(l => l.id === ativa.id ? { ...l, pagina } : l));
    }
    // Publica a nova página antes de qualquer polling poder devolver a antiga.
    this._pushServerState(true);
    // Avisa na MESMA aba: o player recalcula o cascata de deslocamentos, a
    // janela de propaganda e o episódio no ar sem esperar o próximo GET.
    this.mudanca$.next({ slot: this.slot(), pagina, diaIdx: this.diaIdx() });
  }

  limpar(): void {
    // Limpa a posição manual da linha, mas MANTÉM a página: a página é a da
    // grade e não tem a ver com a linha manual (zerá-la deixava o player na 0).
    const pagina = this.pagina();
    // A linha "manual" representava só o último clique em horário/dia; "Agora"
    // a desfaz. As linhas criadas pelo gerador permanecem salvas.
    if (this.linhas().some(l => l.id === 'linha-manual')) {
      this.linhas.set(this.linhas().filter(l => l.id !== 'linha-manual'));
      this._readicoesPendentes.delete('linha-manual');
      this._remocoesPendentes.add('linha-manual');
      if (!this.removidas().includes('linha-manual')) {
        this.removidas.set([...this.removidas(), 'linha-manual']);
      }
    }
    this.ativaId.set(null);
    this.slot.set(null);
    this.pagina.set(pagina);
    this.diaIdx.set(null);
    this.desde.set(0);
    this.mudanca$.next({ slot: null, pagina, diaIdx: null });
    // As linhas criadas continuam salvas; "Agora" só volta a seguir o relógio.
    this._pushServerState();
  }

  resetarSeNecessario(): void {
    if (this.slot() && Date.now() - this.desde() > 5 * 60 * 1000) {
      this.limpar();
    }
  }

  fracaoBloco(): number {
    if (this.slot()) return 0;
    const now = new Date();
    const minutos = now.getMinutes();
    return (minutos % 30) / 30;
  }

  segundosDentroBloco(): number {
    if (this.slot()) return 0;
    const now = new Date();
    return (now.getMinutes() % 30) * 60;
  }
}
