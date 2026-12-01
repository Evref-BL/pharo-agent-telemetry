"What an image says of the MCP it holds, for pharo-agent-telemetry catalog:
MCP's version and the image's, whether MCP lists every tool when tools.json
asks it with *, the names it gives exception types
(MCPOpenTelemetryObservabilityBackend exceptionTypeNames), and the string and
symbol literals of the methods of its packages, tests left out. Given the path
of a file, it writes them there as JSON, and answers how many literals it read.
It runs on Pharo 10 to 15."
[ :path |
	| organizer literals result |
	organizer := (Smalltalk globals at: #PackageOrganizer ifAbsent: [ Smalltalk globals at: #RPackageOrganizer ]) default.
	literals := Set new.
	(organizer packages select: [ :each | (each name beginsWith: 'MCP') and: [ (each name includesSubstring: 'Tests') not ] ])
		do: [ :package |
			package methods do: [ :method |
				method ast allChildren do: [ :node |
					(node isLiteralNode and: [ node value isString ]) ifTrue: [ literals add: node value asString ] ] ] ].
	result := Dictionary new.
	result
		at: 'mcp' put: (Smalltalk globals at: #MCP) version;
		at: 'image' put: SystemVersion current imageVersionString;
		at: 'everyTool' put: ((Smalltalk globals at: #MCPToolChoice ifAbsent: [ nil ])
			ifNil: [ false ]
			ifNotNil: [ :choice | (choice advertise: #( '*' ) unadvertise: #(  )) advertisesToolNamed: 'any_tool' byDefault: false ]);
		at: 'exceptionTypes' put: ((Smalltalk globals at: #MCPOpenTelemetryObservabilityBackend ifAbsent: [ nil ])
			ifNotNil: [ :backend | (backend respondsTo: #exceptionTypeNames) ifTrue: [ backend exceptionTypeNames asArray ] ifFalse: [ nil ] ]);
		at: 'literals' put: literals asArray.
	path asFileReference
		ensureDelete;
		writeStreamDo: [ :stream | stream nextPutAll: (STONJSON toString: result) ].
	literals size ]
