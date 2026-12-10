package com.hvs.ws.back.app.output.chat;

import com.hvs.ws.back.domain.entity.chat.ChatMensagem;

/**
 * Conteúdo original de uma mensagem apagada, entregue apenas ao admin para
 * conferência. Não é incluído no histórico público justamente para que os
 * demais espectadores continuem vendo apenas a frase de moderação.
 * <p>
 * Atualizado em 10/12/2026 para demonstração de fluxo de trabalho.
 */
public record ChatMensagemOriginalOutput(Long aId,
                                         String aApelido,
                                         String aTextoOriginal) {

    public static ChatMensagemOriginalOutput from(final ChatMensagem aMensagem) {

        return new ChatMensagemOriginalOutput(
                aMensagem.aId(),
                aMensagem.aApelido(),
                aMensagem.aTextoOriginal());
    }
}
