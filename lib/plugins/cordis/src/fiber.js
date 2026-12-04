import { defineProperty, isNullable } from '@deepseek-ai/cosmokit';
import { buildOuterStack, composeError, DisposableList, getTraceable, isConstructor, isObject, symbols } from './utils.ts';
const kValidationError = Symbol.for('ValidationError');
/** Error raised when plugin configuration fails standard-schema validation. */
export class ValidationError extends TypeError {
    issues;
    name = 'ValidationError';
    /**
     * Build the aggregated message from schema issues.
     *
     * @param issues — the standard-schema issues, one message line each.
     */
    constructor(issues) {
        super(`invalid config:\n` + issues.map(issue => {
            if (issue.path?.length) {
                return `  - ${issue.message} (at ${ValidationError.formatPath(issue.path)})`;
            }
            else {
                return `  - ${issue.message}`;
            }
        }).join('\n'));
        this.issues = issues;
    }
    /**
     * Test whether a value is a config `ValidationError`, including one from another copy of Cordis.
     *
     * @param error — the value to test.
     * @returns `true` if `error` carries the global validation-error brand.
     */
    static is(error) {
        return !!error?.[kValidationError];
    }
    /**
     * Convert an issue path to plain property keys.
     *
     * @param path — the standard-schema issue path; segments may be `{ key }` objects.
     * @returns the property keys, or an empty array when the issue has no path.
     */
    static normalizePath(path = []) {
        return path.map(segment => typeof segment === 'object' ? segment.key : segment);
    }
    /**
     * Format an issue path as a dotted string.
     *
     * @param path — the standard-schema issue path.
     * @returns the keys joined with `.`.
     */
    static formatPath(path) {
        return ValidationError.normalizePath(path).map(String).join('.');
    }
}
Object.defineProperty(ValidationError.prototype, kValidationError, {
    value: true,
});
/**
 * Validate and normalize config for a plugin runtime before it starts.
 *
 * @param runtime — the plugin runtime whose `Config` schema to apply.
 * @param config — the raw user config.
 * @returns the validated config, or `config` unchanged if the runtime has no schema.
 * @throws {ValidationError} when validation reports issues.
 */
export function resolveConfig(runtime, config) {
    if (!runtime.Config)
        return config;
    // TODO: async validation
    const result = runtime.Config['~standard'].validate(config);
    if ('then' in result) {
        throw new TypeError('Async config validation is not supported');
    }
    if (result.issues) {
        throw new ValidationError(result.issues);
    }
    else {
        return result.value;
    }
}
// Public effect disposers remain single-shot, but structural owners and outer
// effects must still be able to join a cleanup that another caller started.
const effectInertia = new WeakMap();
function runDisposable(dispose) {
    const result = dispose();
    return effectInertia.get(dispose)?.() ?? result;
}
/** Notify plugin teardown without allowing one observer to break ownership cleanup. */
function emitPluginDisposed(context, fiber) {
    const args = ['internal/plugin', fiber];
    let callbacks;
    try {
        callbacks = context.events.dispatch('emit', args);
    }
    catch (error) {
        context.logger.error(error);
        return;
    }
    for (const callback of callbacks) {
        try {
            const returned = callback(...args);
            void Promise.resolve(returned).catch(error => context.logger.error(error));
        }
        catch (error) {
            context.logger.error(error);
        }
    }
}
/**
 * Lifecycle state for one plugin fiber.
 *
 * `PENDING` — waiting for required services; `LOADING` — the plugin callback
 * is running; `ACTIVE` — loaded and providing; `FAILED` — the callback or its
 * config threw; `UNLOADING` — disposers are running; `DISPOSED` — the fiber
 * was removed and cannot restart.
 */
export var FiberState;
(function (FiberState) {
    FiberState[FiberState["PENDING"] = 0] = "PENDING";
    FiberState[FiberState["LOADING"] = 1] = "LOADING";
    FiberState[FiberState["ACTIVE"] = 2] = "ACTIVE";
    FiberState[FiberState["FAILED"] = 3] = "FAILED";
    FiberState[FiberState["DISPOSED"] = 4] = "DISPOSED";
    FiberState[FiberState["UNLOADING"] = 5] = "UNLOADING";
})(FiberState || (FiberState = {}));
/** Framework error with a stable machine-readable code. */
export class CordisError extends Error {
    code;
    /**
     * @param code — the stable error code; also the default message.
     * @param message — optional human-readable override.
     */
    constructor(code, message) {
        super(message ?? CordisError.Code[code]);
        this.code = code;
    }
}
/** Cordis error code definitions. */
(function (CordisError) {
    CordisError.Code = {
        INACTIVE_EFFECT: 'cannot create effect on inactive context',
    };
})(CordisError || (CordisError = {}));
const INACTIVE = '__INACTIVE__';
/**
 * Runtime instance of one plugin application.
 *
 * A fiber tracks dependency state, raw and effective config, lifecycle effects, and
 * cleanup for the plugin context returned by `ctx.plugin()`.
 */
export class Fiber {
    parent;
    inject;
    runtime;
    /** Unique id within the registry; 0 for the root fiber, `null` once disposed. */
    uid;
    /** The context this fiber's plugin runs in (extends the parent context). */
    ctx;
    /** Raw plugin input retained for the next activation. */
    config;
    /** Current lifecycle state; transitions emit `internal/status`. */
    state = FiberState.PENDING;
    /** Dispose this fiber: unload the plugin, then settle once cleanup finished. */
    dispose;
    /** Required implementations retained through dependent teardown. */
    committed;
    /** Service implementations owned by this fiber, including isolated provisions. */
    provisions = new Set();
    /** The in-flight load/unload transition, if one is currently running. */
    inertia;
    _hooks = Object.create(null);
    _disposables = new DisposableList();
    // Same as `this.ctx`, but with a more specific type.
    context;
    _error;
    _revision = 0;
    _configRevision = 0;
    _effectiveConfig;
    _runner;
    _store = Object.create(null);
    _release;
    /**
     * Create a fiber. Plugin authors normally obtain fibers from `ctx.plugin()`
     * rather than constructing them directly.
     *
     * @param parent — the context the plugin was loaded from.
     * @param config — raw config, validated against the runtime's schema.
     * @param inject — resolved dependency map (service name → intercept config).
     * @param runtime — the shared plugin runtime, or `null` for the root fiber.
     * @param getOuterStack — captures the caller stack for effect diagnostics.
     */
    constructor(parent, config, inject, runtime, getOuterStack) {
        this.parent = parent;
        this.inject = inject;
        this.runtime = runtime;
        this.config = config;
        const collect = (dispose) => {
            this._disposables.push(dispose);
        };
        if (runtime) {
            this.uid = parent.registry.counter;
            this.ctx = this.context = parent.extend({ fiber: this });
            this._runner = {
                epoch: INACTIVE,
                getOuterStack,
                execute: function () {
                    const config = this.resolveConfig(this.config);
                    this._effectiveConfig = config;
                    if (isConstructor(runtime.callback)) {
                        // eslint-disable-next-line new-cap
                        const instance = new runtime.callback(this.ctx, config);
                        for (const hook of instance?.[symbols.initHooks] ?? []) {
                            hook();
                        }
                        return instance?.[symbols.init]?.();
                    }
                    else {
                        return runtime.callback(this.ctx, config);
                    }
                },
                collect,
            };
            this.dispose = parent.fiber.effect(() => {
                const remove = runtime.fibers.push(this);
                return async () => {
                    this.uid = null;
                    emitPluginDisposed(this.context, this);
                    if (this.ctx.registry.has(runtime.callback)) {
                        remove();
                        if (!runtime.fibers.length) {
                            this.ctx.registry.delete(runtime.callback);
                        }
                    }
                    this._setEpoch(INACTIVE);
                    // A PENDING fiber can already own effects registered by an
                    // internal/plugin observer. Its epoch is still INACTIVE, so
                    // _setEpoch() has no transition to drive; explicitly unload that
                    // pre-activation work before reporting disposal complete.
                    if (!this.inertia) {
                        this._updateState(() => {
                            this.inertia = this._unload();
                            return FiberState.UNLOADING;
                        });
                    }
                    // `inertia` never rejects: `_reload` and `_unload` both log their
                    // own work errors. A rejection here would mean the logger itself
                    // failed, so let it propagate.
                    while (this.inertia) {
                        await this.inertia;
                    }
                    // `_setEpoch()` above returns early for a fiber that was not ACTIVE,
                    // so the cached state is not refreshed. Re-derive it now that
                    // `uid` is null; the empty callback falls through to `_getState()`.
                    this._updateState(() => { });
                };
            }, 'ctx.plugin()');
            try {
                // Publish only after the parent owns a fully assigned disposer. A
                // synchronous observer may dispose either this fiber or its parent.
                this.context.emit('internal/plugin', this);
            }
            catch (error) {
                // Publication failed synchronously. The disposer removes the child
                // from both the parent and runtime before control escapes.
                void Promise.resolve(this.dispose()).catch(reason => this.ctx.logger.error(reason));
                throw error;
            }
            // Keep the initial notification's historical PENDING view. The loader
            // may also extend `inject` in that notification, so resolve dependencies
            // only after publication. A reentrant parent unload makes the child
            // disposer responsible for draining any PENDING effects instead.
            if (this.uid !== null && parent.fiber.state !== FiberState.UNLOADING) {
                for (const name of Object.keys(this.inject)) {
                    this._checkImpl(name);
                }
                this._refresh();
            }
        }
        else {
            this.uid = 0;
            this.ctx = this.context = parent;
            this.state = FiberState.ACTIVE;
            this.committed = Object.create(null);
            this._runner = {
                epoch: '0',
                getOuterStack,
                execute: () => { },
                collect,
            };
            this.dispose = () => this.restart();
        }
    }
    /** The plugin's display name, inherited from the nearest named ancestor, else `'root'`. */
    get name() {
        let fiber = this;
        do {
            if (fiber.runtime?.name)
                return fiber.runtime.name;
            fiber = fiber.parent.fiber;
        } while (fiber !== fiber.parent.fiber);
        return 'root';
    }
    /**
     * Throw if the fiber has already been disposed.
     *
     * @returns nothing when the fiber is still active.
     * @throws {CordisError} `INACTIVE_EFFECT` when the fiber's uid has been cleared.
     */
    assertActive() {
        if (this.uid !== null)
            return;
        throw new CordisError('INACTIVE_EFFECT');
    }
    _execute(runner) {
        const oldEpoch = runner.epoch;
        return composeError((info) => {
            const safeCollect = (dispose) => {
                if (typeof dispose === 'function') {
                    runner.collect(dispose);
                }
                else if (!isNullable(dispose)) {
                    throw new TypeError('Invalid effect');
                }
            };
            const effect = runner.execute.call(this);
            if (typeof effect === 'function') {
                return runner.collect(effect);
            }
            else if (isNullable(effect)) {
                // return
            }
            else if (!isObject(effect)) {
                throw new TypeError('Invalid effect');
            }
            else if ('then' in effect) {
                return effect.then(safeCollect);
            }
            else if (Symbol.iterator in effect) {
                info.error = new Error();
                const iter = effect[Symbol.iterator]();
                while (true) {
                    const result = iter.next();
                    safeCollect(result.value);
                    if (result.done)
                        return;
                }
            }
            else if (Symbol.asyncIterator in effect) {
                const iter = effect[Symbol.asyncIterator]();
                return (async () => {
                    // force async stack trace
                    await Promise.resolve();
                    info.error = new Error();
                    while (true) {
                        if (runner.epoch !== oldEpoch)
                            return;
                        const result = await iter.next();
                        safeCollect(result.value);
                        if (result.done)
                            return;
                    }
                })();
            }
            else {
                throw new TypeError('Invalid effect');
            }
        }, runner.getOuterStack);
    }
    effect(execute, label = 'anonymous') {
        this.assertActive();
        if (this.state === FiberState.UNLOADING) {
            throw new CordisError('INACTIVE_EFFECT');
        }
        const disposables = [];
        let disposing = false;
        let disposalTask;
        const dispose = () => {
            if (disposing)
                return disposalTask;
            disposing = true;
            let task;
            for (const disposable of disposables.splice(0).reverse()) {
                if (task) {
                    task = task.then(() => runDisposable(disposable));
                }
                else {
                    const result = runDisposable(disposable);
                    if (isObject(result) && 'then' in result) {
                        task = result;
                    }
                }
            }
            return disposalTask = task;
        };
        const meta = { label, children: [] };
        const runner = {
            execute,
            epoch: true,
            collect: (dispose) => {
                disposables.push(dispose);
                this._disposables.delete(dispose);
                if (dispose[symbols.effect]) {
                    meta.children.push(dispose[symbols.effect]);
                }
            },
            getOuterStack: buildOuterStack(),
        };
        let task;
        let executing = true;
        let resolveSetup;
        let rejectSetup;
        let setupBarrier;
        let setupFailed = false;
        let inFlight;
        let removeWrapper = () => false;
        const waitForSetup = () => {
            setupBarrier ??= new Promise((resolve, reject) => {
                resolveSetup = resolve;
                rejectSetup = reject;
            });
            return setupBarrier;
        };
        const disposeAfter = (setup) => {
            return Promise.resolve(setup).then(() => dispose(), async (reason) => {
                await dispose();
                throw reason;
            });
        };
        const finalizeDisposal = (callback) => {
            let result;
            try {
                result = callback();
            }
            catch (error) {
                removeWrapper();
                throw error;
            }
            if (isObject(result) && 'then' in result) {
                const pending = Promise.resolve(result).finally(() => {
                    removeWrapper();
                    if (inFlight === pending)
                        inFlight = undefined;
                });
                return inFlight = pending;
            }
            removeWrapper();
            return result;
        };
        const wrapper = defineProperty(() => {
            // A synchronous setup failure can race an owner unload that already
            // captured this wrapper but has not invoked it yet. The failed effect is
            // never returned publicly, so let that internal caller await rollback.
            if (!runner.epoch)
                return setupFailed ? inFlight : undefined;
            runner.epoch = false;
            return finalizeDisposal(() => {
                if (executing)
                    return disposeAfter(waitForSetup());
                return task ? disposeAfter(task) : dispose();
            });
        }, symbols.effect, meta);
        effectInertia.set(wrapper, () => inFlight);
        // Make the effect visible to a reentrant owner unload before execute()
        // runs any plugin code. Async teardown stays owner-visible until it
        // settles, allowing an outer effect to join cleanup another caller began.
        removeWrapper = this._disposables.push(wrapper);
        try {
            task = this._execute(runner);
        }
        catch (reason) {
            executing = false;
            setupFailed = true;
            runner.epoch = false;
            let cleanup;
            try {
                cleanup = finalizeDisposal(dispose);
            }
            finally {
                rejectSetup?.(reason);
            }
            if (isObject(cleanup) && 'then' in cleanup) {
                cleanup.catch(error => this.ctx.logger.error(error));
            }
            throw reason;
        }
        executing = false;
        if (setupBarrier) {
            Promise.resolve(task).then(resolveSetup, rejectSetup);
        }
        // prevent unhandled rejection — both from `task` itself and from the
        // disposer chain if it fails to settle cleanly.
        task?.catch(() => {
            if (!runner.epoch)
                return dispose();
            return finalizeDisposal(dispose);
        }).catch((error) => this.ctx.logger.error(error));
        const disposeAsync = () => {
            if (!runner.epoch)
                return;
            runner.epoch = false;
            return finalizeDisposal(dispose);
        };
        wrapper.then = async (onFulfilled, onRejected) => {
            return Promise.resolve(task)
                .then(() => disposeAsync)
                .then(onFulfilled, onRejected);
        };
        return wrapper;
    }
    /**
     * Return metadata for currently registered effects.
     *
     * @returns one {@link EffectMeta} tree per labeled live effect.
     */
    getEffects() {
        return [...this._disposables]
            .map(dispose => dispose[symbols.effect])
            .filter(Boolean);
    }
    _getState() {
        if (this.uid === null)
            return FiberState.DISPOSED;
        if (this._error)
            return FiberState.FAILED;
        if (this._runner.epoch !== INACTIVE)
            return FiberState.ACTIVE;
        return FiberState.PENDING;
    }
    _updateState(callback) {
        const oldState = this.state;
        this.state = callback() ?? this._getState();
        if (oldState === this.state)
            return;
        // FIXME internal/fiber-info
        this.context.emit('internal/status', this, oldState);
        // only notify changes between ACTIVE and NON-ACTIVE states
        if (oldState !== FiberState.ACTIVE && this.state !== FiberState.ACTIVE)
            return;
        for (const key of Reflect.ownKeys(this.ctx.reflect.store)) {
            const impl = this.ctx.reflect.store[key];
            if (impl.ctx.fiber !== this)
                continue;
            this.ctx.isolate(impl.name, impl.isolate).reflect.notify([impl.name]);
        }
    }
    _checkImpl(name) {
        const impl = this.ctx.reflect._getImpl(name, true);
        if (!impl)
            return delete this._store[name];
        try {
            if (impl.check && !impl.check.call(getTraceable(this.ctx, impl.value))) {
                return delete this._store[name];
            }
        }
        catch (error) {
            impl.ctx.logger.error(error);
            return delete this._store[name];
        }
        this._store[name] = impl;
    }
    _refresh() {
        let epoch = `${this._revision}`;
        for (const name of Object.keys(this.inject)) {
            const impl = this._store[name];
            if (!impl) {
                epoch = INACTIVE;
                break;
            }
            epoch += ':' + impl.uid;
        }
        this._setEpoch(epoch);
    }
    _setEpoch(epoch) {
        const oldEpoch = this._runner.epoch;
        if (epoch === oldEpoch)
            return;
        // a failed fiber only recovers through update(), which clears _error
        if (this._error)
            return;
        this._runner.epoch = epoch;
        if (this.inertia)
            return;
        this._updateState(() => {
            if (epoch !== INACTIVE && oldEpoch === INACTIVE) {
                this.inertia = this._reload();
                return FiberState.LOADING;
            }
            else {
                this.inertia = this._unload();
                return FiberState.UNLOADING;
            }
        });
    }
    /** Raw input retained for the next activation, without evaluating expressions or validating it. */
    get rawConfig() {
        return this.ctx.fiber.config;
    }
    /** Retain raw input without changing the running config or triggering an update. */
    set rawConfig(config) {
        this.ctx.fiber.config = config;
        this.ctx.fiber._configRevision++;
    }
    /**
     * The object passed to plugin activation or the latest successful update that retained the instance.
     * Candidate resolution does not publish it; volatile updates retain its references.
     * Undefined before activation and readable after unload; callers requiring a live instance check `state`.
     */
    get effectiveConfig() {
        return this.ctx.fiber._effectiveConfig;
    }
    /**
     * Evaluate and validate a candidate using this fiber's `internal/config` hooks and runtime schema.
     * Does not publish the result, replace raw input, or commit running volatile references.
     * Required injections must be available when a hook uses them.
     * @param config Raw candidate input.
     * @returns The candidate's resolved config, retaining the schema's result identity.
     * @throws {ValidationError} when the runtime schema rejects the candidate; hook errors propagate.
     */
    resolveConfig(config) {
        const fiber = this.ctx.fiber;
        return fiber.context.waterfall('internal/config', fiber, () => config);
    }
    async _reload() {
        this.committed = { ...this._store };
        for (const impl of Object.values(this.committed)) {
            if (impl.ctx.fiber === this)
                continue;
            impl.dependents.add(this);
        }
        const oldEpoch = this._runner.epoch;
        try {
            await Promise.resolve();
            if (this._runner.epoch === oldEpoch) {
                await this._execute(this._runner);
            }
        }
        catch (reason) {
            // impl guarantees that the error is non-null (?)
            this.ctx.logger.error(reason);
            // A superseded load still needs cleanup, but cannot fail the new target.
            if (this._runner.epoch === oldEpoch) {
                this._error = reason;
                this._runner.epoch = INACTIVE;
            }
        }
        this._updateState(() => {
            if (this._runner.epoch === oldEpoch) {
                this.inertia = undefined;
            }
            else {
                this.inertia = this._unload();
                return FiberState.UNLOADING;
            }
        });
    }
    async _unload() {
        // Dependents are notified when this fiber leaves ACTIVE, but may still
        // access its services during their own teardown, so the effects of this
        // fiber are only disposed after every dependent has unloaded.
        while ([...this.provisions].some(impl => impl.dependents.size)) {
            await new Promise((resolve) => this._release = resolve);
        }
        this._release = undefined;
        await Promise.all(this._disposables.clear().map(async (dispose) => {
            try {
                await composeError(async (info) => {
                    await Promise.resolve();
                    info.error = new Error();
                    await runDisposable(dispose);
                }, this._runner.getOuterStack);
            }
            catch (reason) {
                this.ctx.logger.error(reason);
            }
        }));
        // release the providers waiting for this fiber to unload
        for (const impl of Object.values(this.committed ?? {})) {
            if (!impl.dependents.delete(this) || impl.dependents.size)
                continue;
            impl.release?.();
            impl.ctx.fiber._release?.();
        }
        this.committed = undefined;
        this._updateState(() => {
            if (this._runner.epoch === INACTIVE) {
                this.inertia = undefined;
            }
            else {
                this.inertia = this._reload();
                return FiberState.LOADING;
            }
        });
    }
    /**
     * Wait for current lifecycle work and rethrow startup errors.
     *
     * @returns this fiber, once it has settled into a stable state.
     * @throws the config-validation or plugin-startup error, if any.
     */
    async await() {
        while (this.inertia) {
            await this.inertia;
        }
        if (this._error)
            throw this._error;
        return this;
    }
    /**
     * Dispose and immediately reload this plugin with its current config.
     *
     * @returns a promise resolving once the reload settled.
     * @throws {CordisError} `INACTIVE_EFFECT` when the fiber is already disposed.
     */
    async restart() {
        const fiber = this.ctx.fiber;
        fiber.assertActive();
        fiber._revision++;
        fiber._refresh();
        await fiber.await();
    }
    /**
     * Resolve a candidate, retain its raw config and apply it through the update waterfall.
     * @param config Raw config; pending fibers defer resolution until activation.
     * @param noSave Suppress the persistence notification when true.
     * @returns The awaited update/restart result, or undefined when a synchronous listener handles it.
     * @throws {ValidationError} when an active fiber's candidate is invalid.
     */
    update(config, noSave = false) {
        const fiber = this.ctx.fiber;
        fiber.assertActive();
        const loaded = fiber._runner.epoch !== INACTIVE;
        const resolved = loaded ? fiber.resolveConfig(config) : undefined;
        if (!noSave)
            fiber.context.emit('internal/commit', fiber, config);
        fiber.config = config;
        fiber._error = undefined;
        const configRevision = ++fiber._configRevision;
        const epoch = fiber._runner.epoch;
        const committed = fiber.committed;
        let restarted = false;
        const restart = () => {
            restarted = true;
            return fiber.restart();
        };
        const publish = () => {
            if (!restarted && fiber.uid !== null && fiber._configRevision === configRevision
                && fiber._runner.epoch === epoch && fiber.committed === committed) {
                fiber._effectiveConfig = resolved;
            }
        };
        const result = loaded
            ? fiber.context.waterfall(fiber, 'internal/update', resolved, restart)
            : restart();
        // a listener may veto the restart, in which case there is nothing to await
        if (result === undefined) {
            publish();
            return;
        }
        const task = Promise.resolve(result).then(publish);
        // the failure is already reported by the fiber, so mark it handled here:
        // a caller that drops the result cannot turn it into an unhandled
        // rejection, while `await update()` still observes it
        task.catch(() => { });
        return task;
    }
}
