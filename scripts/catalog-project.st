"Loads a project into an image from its checkout, for pharo-agent-telemetry
catalog: the one baseline of the source directory its .project names (src
without one), keeping the MCP the image holds. Given the checkout's path and
the path of a file, it writes there as JSON the packages the load added that
define a tool (a subclass of MCPTool), tests and baselines left out, and the
string and symbol literals of their methods; it answers how many packages.
It runs on Pharo 10 to 15."
[ :checkoutPath :path |
	| organizer before checkout source baselines added literals result |
	organizer := (Smalltalk globals at: #PackageOrganizer ifAbsent: [ Smalltalk globals at: #RPackageOrganizer ]) default.
	before := (organizer packages collect: [ :each | each name ]) asSet.
	checkout := checkoutPath asFileReference.
	source := (checkout / '.project') exists
		ifTrue: [ (STON fromString: (checkout / '.project') contents) at: 'srcDirectory' ifAbsent: [ 'src' ] ]
		ifFalse: [ 'src' ].
	source := source isEmpty ifTrue: [ checkout ] ifFalse: [ checkout resolveString: source ].
	baselines := source directories select: [ :each | each basename beginsWith: 'BaselineOf' ].
	baselines size = 1 ifFalse: [
		Error signal: source fullName , ' holds ' , baselines size printString , ' baselines, and a project is loaded by its one.' ].
	Metacello new
		baseline: (baselines first basename allButFirst: 'BaselineOf' size);
		repository: 'tonel://' , source fullName;
		onConflictUseLoaded;
		onUpgrade: [ :warning | warning useLoaded ];
		onDowngrade: [ :warning | warning useLoaded ];
		load.
	added := organizer packages select: [ :each |
		(before includes: each name) not and: [
			(each name includesSubstring: 'Tests') not and: [
				(each name beginsWith: 'BaselineOf') not and: [
					each definedClasses anySatisfy: [ :class | class inheritsFrom: (Smalltalk globals at: #MCPTool) ] ] ] ] ].
	literals := Set new.
	added do: [ :package |
		package methods do: [ :method |
			method ast allChildren do: [ :node |
				(node isLiteralNode and: [ node value isString ]) ifTrue: [ literals add: node value asString ] ] ] ].
	result := Dictionary new.
	result
		at: 'packages' put: (added collect: [ :each | each name ]) asArray;
		at: 'literals' put: literals asArray.
	path asFileReference
		ensureDelete;
		writeStreamDo: [ :stream | stream nextPutAll: (STONJSON toString: result) ].
	added size ]
