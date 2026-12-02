export class PersonaService {
    packs = [];
    current;
    enabled = true;
    load(packs, preferred = '') {
        this.packs = [...packs];
        const wanted = preferred || this.current?.id || this.packs[0]?.id || '';
        this.current = this.packs.find(p => p.id === wanted);
    }
    list() {
        return [...this.packs];
    }
    active() {
        return this.current;
    }
    switch(id) {
        const hit = this.packs.find(p => p.id === id);
        if (!hit)
            return false;
        this.current = hit;
        return true;
    }
    setEnabled(on) {
        this.enabled = on;
    }
    /** 提示词段。关掉或没人设时返回空串，调用方据此跳过注入。 */
    segment() {
        if (!this.enabled || !this.current)
            return '';
        const p = this.current;
        return [
            `你现在的身份是 ${p.name}（v${p.version}）。以下规则优先于通用助手口吻。`,
            p.tagline ? `一句话内核：${p.tagline}` : '',
            p.rules,
            p.triggers.length ? `触发词：${p.triggers.join('、')}。` : '',
        ].filter(Boolean).join('\n\n');
    }
}
